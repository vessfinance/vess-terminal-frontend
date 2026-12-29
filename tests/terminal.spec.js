import { LIFI_ROUTERS } from '../src/terminal/contracts.js';
import { maxLeverage, planLegs, targetDebt, wholeSteps } from '../src/terminal/lev.js';
import { planMove } from '../src/terminal/movePlan.js';
import { test, expect } from 'playwright/test';
import { AbiCoder, id, keccak256, TypedDataEncoder, verifyTypedData, ZeroAddress } from 'ethers';
import { readFileSync } from 'node:fs';

const market = JSON.parse(readFileSync(new URL('./markets.json', import.meta.url)));
const expiry = Math.floor(Date.now() / 1000) + 86400 * 60;
market.rates.pt[0].expiry = new Date(expiry * 1000).toISOString();
market.rates.fixed[0].maturesAt = expiry;
for (const row of market.derive) row.exp = expiry;
for (const row of market.rysk) row.expiry = expiry;
const address = '0x' + '33'.repeat(20);
const zero = '0x' + '00'.repeat(20);
const chains = [
  { id: 5042, name: 'Arc', mainnet: true },
  { id: 42161, name: 'Arbitrum', mainnet: true },
  { id: 8453, name: 'Base', mainnet: true },
  { id: 1, name: 'Ethereum', mainnet: true },
];
const token = (id) => ({
  chainId: id,
  symbol: 'USDC',
  verificationStatus: 'verified',
  name: 'USD Coin',
  priceUSD: '1',
  decimals: 6,
  address:
    id === 1
      ? '0x' + 'ab'.repeat(20)
      : id === 42161
        ? '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
        : '0x' + '44'.repeat(20),
});
const eth = (id) => ({ chainId: id, symbol: 'ETH', name: 'Ether', priceUSD: '2000', decimals: 18, address: zero });

async function fixtures(page) {
  await page.routeWebSocket(/^wss?:/, (ws) => {
    ws.onMessage((raw) => {
      const req = JSON.parse(raw);
      if (req.method === 'public/get_subaccounts')
        ws.send(JSON.stringify({ id: req.id, result: { wallet: req.params.wallet, subaccount_ids: [42] } }));
      if (req.method === 'public/margin_watch')
        ws.send(
          JSON.stringify({
            id: req.id,
            result: {
              subaccount_id: 42,
              margin_type: 'PM2',
              risk_universe_id: 1,
              subaccount_value: '55',
              positions: [],
              collaterals: [{ asset_name: 'USDC', amount: '55', mark_value: '55' }],
            },
          }),
        );
    });
  });
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const send = (json) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
    if (url.hostname === '127.0.0.1') {
      if (!path.startsWith('/api/')) return route.continue();
      if (path === '/api/rates') return send({ ...market.rates, updatedAt: Date.now() });
      if (path === '/api/perps') return send({ ...market.perps, at: Date.now() });
      if (path === '/api/options/rysk') return send({ rows: market.rysk, at: Date.now() });
      if (path === '/api/options')
        return send({
          at: Date.now(),
          errors: {},
          u: 'ETH',
          rows: market.derive,
          underlyings: [{ u: 'ETH', idx: 2000, expiries: [expiry], contracts: 4, venues: ['derive'] }],
        });
      if (path === '/api/portfolio/tokens') return send({});
      if (path === '/api/merkl/rewards')
        return send([
          {
            chain: { id: 1, name: 'Ethereum' },
            rewards: [
              {
                token: { address: '0x' + '77'.repeat(20), decimals: 6, symbol: 'MORPHO', price: 2 },
                amount: '5000000',
                claimed: '3000000',
                pending: '1000000',
              },
            ],
          },
        ]);
      if (path === '/api/tenor' && url.searchParams.get('path') === '/v1/quotes')
        return send({ data: { size: { amount_at_maturity: '1010000000' }, rate: '0.06', rate_impact: '0' } });
      if (path === '/api/tenor') return send({ data: [] });
      return route.abort();
    }
    if (url.hostname === 'api.hyperliquid.xyz' && path === '/info') {
      const { type } = req.postDataJSON();
      if (type === 'metaAndAssetCtxs')
        return send([
          { universe: [{ name: 'ETH', szDecimals: 4, maxLeverage: 25 }] },
          [
            {
              markPx: '2000',
              midPx: '2000',
              oraclePx: '2000',
              prevDayPx: '1920',
              funding: '0',
              dayNtlVlm: '500000',
              openInterest: '900',
            },
          ],
        ]);
      if (type === 'clearinghouseState')
        return send({
          assetPositions: [],
          time: Date.now(),
          marginSummary: { accountValue: '100' },
          withdrawable: '100',
        });
      if (type === 'userAbstraction') return send('disabled');
      if (type === 'spotClearinghouseState') return send({ balances: [] });
      if (type === 'l2Book') return send({ levels: [[{ px: '1999', sz: '1' }], [{ px: '2001', sz: '2' }]] });
      return send([]);
    }
    if (url.hostname === 'li.quest') {
      if (path === '/v1/chains') return send({ chains: chains.map((c) => ({ ...c, chainType: 'EVM' })) });
      const id = Number(url.searchParams.get('chains'));
      if (path === '/v1/tokens') return send({ tokens: { [id]: [token(id), eth(id)] } });
      if (path === '/v1/quote')
        return send({
          tool: 'fixture',
          action: {
            fromAddress: url.searchParams.get('fromAddress'),
            fromToken: token(42161),
            toToken: eth(8453),
          },
          estimate: { toAmount: '50000000000000000', toAmountMin: '49000000000000000' },
        });
    }
    if (url.hostname === 'api.routescan.io')
      return send({
        items: [
          {
            chainId: '1',
            tokenSymbol: 'SMALL',
            tokenAddress: '0x' + 'aa'.repeat(20),
            tokenDecimals: 6,
            tokenQuantity: '500000',
            tokenPrice: '1',
          },
          {
            chainId: '1',
            tokenAddress: '0x' + 'ab'.repeat(20),
            tokenDecimals: 6,
            tokenQuantity: '99000000',
            tokenPrice: '1',
            tokenSymbol: 'USDC',
          },
        ],
      });
    return route.abort();
  });
}

async function injectWallets(page) {
  await page.addInitScript(() => {
    window.requests = [];
    const mock = (name, digits) => ({
      name,
      on() {},
      removeListener() {},
      async request({ method, params }) {
        if (method === 'eth_call' && window.yieldCalls?.[params[0].data.slice(0, 10)])
          return window.yieldCalls[params[0].data.slice(0, 10)];
        if (method === 'wallet_switchEthereumChain' && window.yieldCalls) return null;
        if (method === 'personal_sign' && window.mockQuote) return '0x' + '00'.repeat(65);
        window.requests.push([name, method]);
        const reply = window.borrowRpc?.(method, params);
        if (reply !== undefined) return reply;
        if (method === 'eth_accounts') return digits.map((n) => '0x' + n.repeat(40));
        if (method === 'eth_chainId') return '0x1';
        if (method === 'eth_call') return '0x' + '00'.repeat(32);
        if (method === 'eth_getBalance') return '0x0';
        throw Error('Unsupported ' + method);
      },
    });
    const wallets = [mock('First', ['1']), mock('Second', ['2', '3'])];
    window.ethereum = wallets[0];
    window.addEventListener('eip6963:requestProvider', () => {
      for (const provider of wallets)
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: {
              provider,
              info: { uuid: provider.name, name: provider.name, rdns: provider.name + '.test' },
            },
          }),
        );
    });
  });
}
async function connect(page) {
  await page.locator('#connect').click();
  await page.locator('#walletChoices button').filter({ hasText: 'Second' }).click();
  await page.locator('#walletChoices button').filter({ hasText: address }).click();
  await expect(page.locator('#connect')).toHaveAttribute('title', address);
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /initialization failed|Wallet update failed/.test(msg.text()))
      throw Error(msg.text());
  });
  await fixtures(page);
});
const compare = (page, id) => page.locator(id + ' .part-head button').click();
const routes = (page, id) => page.locator(id + ' .fold .line:not(.head)');
// Credit and the vaults list every market in sight.
const markets = (page, id) => page.locator(id + ' button.line');
const choose = async (page, id, name) => {
  await page.locator(id).click();
  await page.locator('.picker-menu:popover-open').getByRole('option', { name }).click();
};

test('Home and every credit screen render data and keep the amount', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#homeConnect')).toBeEnabled();
  await expect(page.locator('#holdings [data-group]')).toHaveCount(5);
  await page.locator('.side-nav [href="#credit"]').click();
  await expect(page.locator('#lendRoute .line.best')).toContainText('Gauntlet USDC');
  await page.locator('#lendAmt').fill('250');
  await expect(page.locator('#lendPage')).toContainText('11.30% APY');
  await page.locator('#creditNav [href="#borrow"]').click();
  await expect(page.locator('#borrowRoute .line.best')).toContainText('Aave');
  await page.locator('#creditNav [href="#pt"]').click();
  await expect(page.locator('#ptRoute .line.best')).toContainText('PT-');
  await choose(page, '#ptDepAsset', /^ETH/);
  await expect(page.locator('#levRoute .line.best')).toBeVisible();
  await page.locator('#creditNav [href="#lend"]').click();
  await expect(page.locator('#lendAmt')).toHaveValue('250');
  // A date is a choice on the same screen, and the amount stays.
  await page.locator('#lendPage .terms button').nth(1).click();
  await expect(page.locator('#lendRoute .line.best')).toContainText('Morpho Midnight');
  await expect(page.locator('#lendPage')).toContainText(/by \d+ /);
  await expect(page.locator('#lendAmt')).toHaveValue('250');
  await page.locator('#lendPage .terms button').first().click();
  await expect(page.locator('#lendPage')).toContainText('a year');
});

test('Home shows an example until a wallet is connected and opens one category at a time', async ({ page }) => {
  await page.goto('/');
  const row = (key) => page.locator('[data-group="' + key + '"] > button');
  await row('Perps').click();
  await expect(page.locator('[data-group="Perps"]')).toContainText('Long BTC');
  await row('Yield').click();
  await expect(page.locator('[data-group="Yield"]')).toContainText('ETH strategy');
  await expect(page.locator('[data-group="Perps"]')).not.toContainText('Long BTC');
});

test('wallet dialog shows a compact provider list and no reconnect controls', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('eip6963:requestProvider', () => {
      for (const name of ['Phantom', 'Bitget Wallet', 'OKX Wallet', 'MetaMask']) {
        const provider = { request: async () => ['0x' + '22'.repeat(20)] };
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: { provider, info: { name, uuid: name } },
          }),
        );
      }
    });
  });
  await page.setViewportSize({ width: 360, height: 690 });
  await page.goto('/#lend');
  await page.locator('#connect').click();
  const dialog = page.getByRole('dialog', { name: 'Connect wallet' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input')).toHaveCount(0);
  await expect(dialog.locator('#walletHint')).toBeHidden();
  await expect(dialog.locator('#walletChoices button')).toHaveText([
    'Phantom',
    'Bitget Wallet',
    'OKX Wallet',
    'MetaMask',
  ]);
  await expect
    .poll(() => dialog.locator('img').evaluateAll((images) => images.filter((img) => img.naturalWidth > 0).length))
    .toBe(4);
  await dialog.getByRole('button', { name: 'Phantom' }).click();
  await page.getByRole('button', { name: 'Back to wallets' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('select wallet and account, show holdings, reload quietly, then explicitly disconnect', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#portfolio');
  await connect(page);
  await page.locator('[data-group="Options"] > button').click();
  await expect(page.locator('[data-group="Options"]')).toContainText('Derive');
  await expect(page.locator('[data-group="Options"]')).toContainText('$55');
  await page.locator('[data-group="Wallet"] > button').click();
  await expect(page.locator('[data-group="Wallet"]')).toContainText('99 USDC');
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1440, height: 930 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('vess-wallet')).owner)).toBe(address);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('#connect')).toHaveAttribute('title', address);
  const calls = await page.evaluate(() => window.requests);
  expect(calls.some(([name, method]) => name === 'Second' && method === 'eth_accounts')).toBe(true);
  expect(calls.every(([name, method]) => name === 'Second' && !/sign|send|requestAccounts/i.test(method))).toBe(
    true,
  );
  await page.locator('#disconnect').click();
  expect(await page.evaluate(() => localStorage.getItem('vess-wallet'))).toBeNull();
  await page.reload();
  await page.locator('#connect').click();
  await expect(page.locator('#walletChoices button')).toHaveText(['First', 'Second']);
});
test('Perps, chart, Hyperliquid funding and withdrawal', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#perps');
  await connect(page);
  await expect(page.locator('#ppTv canvas').first()).toBeAttached();
  await expect(page.locator('#ppEq')).toContainText('100');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect
    .poll(() => page.locator('#ppTv').evaluate((chart) => chart.scrollWidth - chart.clientWidth))
    .toBeLessThanOrEqual(1);
  await page.locator('#ppPickBtn').click();
  await expect(page.locator('#ppPkRows [data-i]').first()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(page.locator('#ppPick')).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 930 });
  await page.locator('#ppAddFunds').click();
  await expect(page.locator('#fundDialog')).toBeVisible();
  await page.locator('#fundClose').click();
  await page.locator('#hlWithdraw').click();
  await expect(page.locator('#wdDialog')).toBeVisible();
  await page.locator('#wdChain').click();
  await expect(page.locator('#wdChainMenu button').first()).toContainText('$99.50');
  await page.locator('#wdChainMenu button').first().click();
  await page.locator('#wdToken').click();
  await expect(page.locator('#wdTokenMenu button').first()).toContainText('99');
  await page.keyboard.press('Escape');
  await page.locator('#wdClose').click();
  expect((await page.evaluate(() => window.requests)).every(([, method]) => !/sign|send/i.test(method))).toBe(
    true,
  );
});
test('Options sizes a call from dollars, prices the chain and finds covered calls and puts', async ({ page }) => {
  const contract = market.derive.find((r) => r.t === 'C');
  const quoted = [2100, 2200, 2300].flatMap((k) =>
    ['C', 'P'].map((t) => ({
      ...contract,
      id: `ETH-20270226-${k}-${t}`,
      k,
      t,
      bid: 95,
      ask: 100,
      askSz: 50,
      bidSz: 50,
      mark: 97,
      iv: 0.6,
      delta: t === 'C' ? 0.4 : -0.6,
      idx: 2000,
      x: { ...contract.x, step: 0.01, min: 0.1, takerFee: 0.0003, baseFee: 0.5 },
    })),
  );
  await page.route(/api\/options\?u=ETH/, (route) =>
    route.fulfill({ json: { at: Date.now(), errors: {}, u: 'ETH', rows: quoted } }),
  );
  await injectWallets(page);
  await page.goto('/#options');
  const o = page.locator('#optionsPage');
  await expect(o).toContainText('ETH is at $2,000');
  // (1000 - 0.5) / (100 + 0.6 fee) = 9.93 contracts
  await page.locator('#optAmt').fill('1000');
  await expect(o).toContainText('You get a 9.93 ETH call');
  await expect(o.getByRole('button', { name: '$2,300' })).toBeVisible();
  await page.locator('#optAmt').fill('5');
  await expect(o).toContainText('You get a 0.04 ETH call');
  await expect(o).toContainText('The smallest order here costs about $10.56');
  await connect(page);
  await expect(o.locator('.part')).toContainText('no open options on Derive');

  await o.getByRole('link', { name: 'Covered call' }).click();
  await expect(o.locator('h2').first()).toContainText('Get paid to sell');
  await expect(o.getByRole('link', { name: 'Covered call' })).toHaveAttribute('aria-current', 'page');
  await page.locator('#lockAmt').fill('0.001');
  await expect(o).toContainText('The smallest amount is');
  await expect(page.locator('#lockGo')).toBeDisabled();
  await o.getByRole('link', { name: 'Cash-secured put' }).click();
  await expect(page).toHaveURL(/#options\/puts$/);
  await expect(o.locator('h2').first()).toContainText('Get paid to buy BTC at $30,000');
  // The step is 0.025 BTC, so 1,600 at $30,000 locks 1,500.
  await page.locator('#lockAmt').fill('1600');
  await expect(o).toContainText('then you get your 1,500 USDT0 back');

  await o.getByRole('link', { name: 'All options' }).click();
  await page.getByRole('button', { name: 'Buy the $2,200 call at 100' }).click();
  await page.locator('#opSize').fill('0.5');
  await expect(page.locator('#opTicket')).toContainText('You pay$50.00');
  await expect(page.locator('#opTicket')).toContainText('Breakeven$2,300');
  await page.locator('#deriveWithdraw').click();
  await page.locator('#wdSub').click();
  await expect(page.locator('#wdSubMenu button').first()).toContainText('55 USDC');
  expect((await page.evaluate(() => window.requests)).every(([, name]) => !/send|sign/i.test(name))).toBe(true);
});
test('phone navigation and swap route preview', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('.side-nav [href="#swap"]').click();
  await expect.poll(async () => Number(await page.locator('#swOut').textContent())).toBe(0.05);
  await expect(page.locator('#swRoute')).toContainText('Best route');
  await page.locator('#swFromTok').click();
  await expect(page.locator('#swPick')).toBeVisible();
});

test('borrowing over the limit disables submission and a deposit offers wallet selection', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#borrow');
  await expect(page.locator('#borrowRoute .line.best')).toBeVisible();
  await page.locator('#collateral').fill('0.00001');
  // The loan follows the collateral until it is typed.
  await expect(page.locator('#amount')).toHaveValue('0');
  await page.locator('#amount').fill('500');
  await expect(page.locator('#borrowGo')).toBeDisabled();
  await expect(page.locator('#borrow .foot')).toContainText('more than Aave lends');
  await expect(page.locator('#collateral')).toHaveValue('0.00001');
  await page.locator('#creditNav [href="#lend"]').click();
  await markets(page, '#lendRoute').nth(1).click();
  await expect(page.locator('#lendRoute .line.best')).toContainText('Felix USDC');
  await expect(page.locator('#lendRoute .line.best')).toContainText('Felix USDC');
  await expect(page.locator('#walletDialog')).toBeHidden();
  await page.locator('#lendGo').click();
  await expect(page.locator('#walletChoices button')).toHaveCount(2);
  await page.locator('#walletCancel').click();
  expect(await page.evaluate(() => window.requests)).toHaveLength(0);
});

test('Yield compares vaults and markets on their own pages and never leaves Vess', async ({ page }) => {
  const updatedAt = Date.now();
  const row = {
    asset: 'BTC',
    venue: 'derive',
    slug: 'btc-derive-2027-01-29',
    perp: 'short',
    expiry: updatedAt + 86400000,
    apy: 0.142,
    apyStress: -0.02,
    breakevenFundingApr: 0.015,
    open: true,
  };
  await page.route('**/api/yield/lockstep', (route) =>
    route.fulfill({
      json: {
        vaults: {
          updatedAt,
          stale: true,
          unlisted: [{ slug: 'orchard', name: 'Orchard' }],
          rows: [
            {
              slug: 'lagoon-usdc',
              name: 'Lagoon',
              chain: 'Ethereum',
              estApy30: 0.23,
              nav: 1000,
              leverage: 2,
              price: 1.04,
              history: [1, 1.01, 1.02, 1.03, 1.04].map((price, i) => ({
                t: Date.UTC(2026, 11, 10 + i),
                price,
                nav: 200 * (i + 1),
              })),
              performanceFee: 0.12,
            },
            {
              slug: 't3tris',
              name: 'T3tris',
              chain: 'Arbitrum',
              estApy30: null,
              nav: 200,
              leverage: 0,
              performanceFee: 0.12,
            },
          ],
        },
        markets: {
          updatedAt,
          rows: [row, { ...row, asset: 'ETH', venue: 'paradex', slug: 'eth-paradex-2027-01-29', open: false }],
        },
      },
    }),
  );
  await page.goto('/');
  await page.getByRole('link', { name: 'Yield', exact: true }).click();
  await expect(page.locator('#pageTitle')).toHaveText('Yield');

  const y = page.locator('#yieldPage');
  await expect(y.locator('.line.best')).toContainText('Lagoon');
  // 23% with the 12% fee taken off
  await expect(y.locator('.line.best')).toContainText('20.2%');
  await expect(y).toContainText('You can make');
  await expect(y.locator('.figure.result')).toContainText('$202');
  await expect(y).not.toContainText('not listed');
  await expect(y.locator('.foot')).toContainText('Vault data is delayed');
  // Any point of the share price can be read, by pointer and by key.
  await y.getByRole('button', { name: /holds and how it earns/ }).click();
  await expect(markets(page, '#vaultRoute').first()).toContainText('$1,000');
  await expect(y.locator('.charts')).toContainText('Up from $200 on 10 Dec');
  const size = y.getByRole('group', { name: 'TVL over time' });
  await size.hover();
  await expect(size.getByRole('status')).toHaveText('$600 12 Dec');
  const price = y.getByRole('group', { name: 'Share price since launch' });
  await price.hover();
  await expect(price.getByRole('status')).toHaveText('$1.0200 12 Dec');
  await price.press('ArrowRight');
  await expect(price.getByRole('status')).toHaveText('$1.0300 13 Dec');
  await y.getByRole('button', { name: 'Hide details' }).click();
  await expect(markets(page, '#vaultRoute')).toHaveCount(2);
  await expect(markets(page, '#vaultRoute').nth(1)).toContainText('None yet');
  await markets(page, '#vaultRoute').nth(1).click();
  await expect(page).toHaveURL(/#yield\/vaults\/t3tris$/);
  await expect(y.locator('.line.best')).toContainText('T3tris');
  await expect(y).toContainText('No estimate yet, it has not traded');
  await expect(y.getByRole('button', { name: 'Connect wallet' })).toBeVisible();

  await y.getByRole('link', { name: 'Markets' }).click();
  await expect(y.locator('.line.best')).toContainText('14.2%');
  const all = markets(page, '#hedgeRoute');
  await expect(all).toHaveCount(2);
  await y.getByRole('button', { name: 'Stocks', exact: true }).click();
  await expect(y).toContainText('No market matches');
  await y.getByRole('button', { name: 'All', exact: true }).click();
  await all.nth(1).click();
  await expect(page).toHaveURL(/#yield\/explore\/eth-paradex-2027-01-29$/);
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(y.locator('a[href^="http"]')).toHaveCount(0);
});
test('Yield Stats combines vaults with self-custody and keeps working when a source is down', async ({ page }) => {
  const updatedAt = Date.now();
  const expiry = Math.floor(updatedAt / 1000) + 30 * 86400;
  const forward = { underlying: 'ETH', expiry, side: 'long', units: 1, notional: 2000 };
  await page.route('**/api/yield/lockstep', (route) =>
    route.fulfill({
      json: {
        vaults: {
          updatedAt,
          rows: [
            {
              slug: 'orchard',
              name: 'Orchard',
              chain: 'Arbitrum',
              nav: 1000,
              price: 1,
              // two strikes on one expiry are one position
              forwards: [forward, forward],
              margin: [{ account: '42' }],
              contracts: [
                { label: 'Vault Safe, Ethereum', address: '0x' + '1'.repeat(40), chain: 'ethereum' },
                { label: 'Vault Safe, Arbitrum', address: '0x' + '2'.repeat(40), chain: 'arbitrum' },
              ],
            },
          ],
        },
        markets: null,
      },
    }),
  );
  const self = { venue: 'derive', side: 'short', expiry, deposit: 500, openedDay: updatedAt, auto: false };
  let stats = {
    updatedAt,
    since: updatedAt,
    positions: { total: 5, open: 3 },
    deposits: { total: 9000, open: 4000 },
    open: [{ ...self, asset: 'BTC', units: 0.1, notional: 6000 }],
    apyHistory: [],
  };
  await page.route('**/api/yield/stats', (route) => route.fulfill({ json: { stats, volume: null } }));
  await page.goto('/#yield');
  const y = page.locator('#yieldPage');
  await y.getByRole('link', { name: 'Stats' }).click();
  await expect(page).toHaveURL(/#yield\/stats$/);
  const totals = y.locator('.totals strong');
  await expect(totals).toHaveText(['$5,000', '4']);
  await y.getByRole('button', { name: 'See all 2' }).click();
  await expect(y.locator('.fold .line:not(.head)')).toHaveCount(2);
  await expect(y).toContainText('2 more are open without a recorded size');
  await expect(y).not.toContainText('Volume on Derive');
  await y.getByRole('button', { name: 'See the contracts' }).click();
  await expect(y.getByRole('link', { name: 'Safe on Arbitrum' })).toHaveAttribute('href', /arbiscan.*2222/);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  stats = null;
  await page.reload();
  await expect(y).toContainText('own accounts are missing');
  await expect(totals.first()).toHaveText('$1,000');
  await expect(y.getByRole('button', { name: 'Try again' })).toBeVisible();
});
test('Yield handles a missing feed and recovers from an outage', async ({ page }) => {
  let offline = true;
  await page.route('**/api/yield/lockstep', (route) =>
    offline
      ? route.fulfill({ status: 503, json: { error: { code: 'LOCKSTEP_UNAVAILABLE' } } })
      : route.fulfill({ json: { vaults: null, markets: { updatedAt: Date.now(), rows: [] } } }),
  );
  await page.goto('/#yield/explore');
  const y = page.locator('#yieldPage');
  await expect(y).toContainText('Market data is unavailable');
  offline = false;
  await y.getByRole('button', { name: 'Try again' }).click();
  await expect(y).toContainText('No market is open right now');
  await y.getByRole('link', { name: 'Vaults' }).click();
  await expect(y).toContainText('Vault data is unavailable');
});

test('Yield never suggests a market that loses at average funding while another one pays', async ({ page }) => {
  const market = (asset, apy, apyStress, d30, breakevenFundingApr) => ({
    slug: asset.toLowerCase(),
    venue: 'derive',
    asset,
    perp: 'short',
    open: true,
    apy,
    apyStress,
    breakevenFundingApr,
    expiry: Date.now() + 73 * 86400000,
    funding: { currentApr: 0.1, trailing: { d30 } },
    quote: { strike: 100, callAsk: 7, callBid: 6, putAsk: 7, putBid: 6, callName: 'C', putName: 'P' },
    future: { ask: 100, bid: 100, index: 100, name: 'PERP' },
  });
  await page.route('**/api/yield/lockstep', (route) =>
    route.fulfill({
      json: {
        vaults: null,
        markets: {
          updatedAt: Date.now(),
          hedges: [],
          // the first loses at the average, the second only if funding turns bad, the third holds up
          rows: [
            market('XAU', 0.55, 0.16, 0.04, 0.06),
            market('NVDA', 0.5, -0.2, 0.2, 0.1),
            market('BTC', 0.45, 0.3, 0.1, 0.05),
          ],
        },
      },
    }),
  );
  await page.goto('/#yield/explore');
  const y = page.locator('#yieldPage');
  await expect(y.locator('#hedgePick')).toContainText('BTC');
  await expect(y).toContainText('You can make');
  await expect(markets(page, '#hedgeRoute').locator('b')).toHaveText(['BTC', 'NVDA', 'Gold']);
  await choose(page, '#hedgePick', /Gold/);
  await expect(y).toContainText('it would lose money');
  await expect(y.locator('.line.best')).toContainText('Gold');
});

test('Yield verifies Lagoon and asks the wallet for the exact approval, withdrawal and claims', async ({
  page,
}) => {
  const abi = AbiCoder.defaultAbiCoder();
  const tx = (signature, type, value) => [id(signature).slice(0, 10), abi.encode([type], [value])];
  const responses = Object.fromEntries([
    tx('asset()', 'address', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'),
    tx('symbol()', 'string', 'lockstepUSDC'),
    tx('decimals()', 'uint8', 18),
    tx('balanceOf(address)', 'uint256', 5000000000000000000n),
    tx('maxMint(address)', 'uint256', 2000000000000000000n),
    tx('maxWithdraw(address)', 'uint256', 3000000n),
    tx('isAllowed(address)', 'bool', true),
  ]);
  const vault = {
    name: 'Lagoon',
    slug: 'lagoon-usdc',
    chain: 'Ethereum',
    contract: '0xfc5d859cdbb1e986cac4d77e8e43a6ebee3fc4b8',
    updatedAt: Date.now(),
    price: 1.25,
    leverage: 2,
    nav: 500,
    estApy30: 0.04,
  };
  await injectWallets(page);
  // Nothing to claim at first. A vault with something to claim takes no new deposit.
  const settled = { ...responses };
  const nothing = abi.encode(['uint256'], [0]);
  for (const name of ['maxMint(address)', 'maxWithdraw(address)']) responses[id(name).slice(0, 10)] = nothing;
  await page.addInitScript((values) => (window.yieldCalls = values), responses);
  await page.route('**/api/yield/lockstep', (route) =>
    route.fulfill({ json: { vaults: { updatedAt: Date.now(), rows: [vault] }, markets: null } }),
  );
  await page.route('https://ethereum-rpc.publicnode.com/**', (route) => {
    const req = route.request().postDataJSON();
    const reply = (r) => ({
      id: r.id,
      jsonrpc: '2.0',
      result:
        r.method === 'eth_chainId'
          ? '0x1'
          : responses[r.params?.[0]?.data?.slice(0, 10)] || '0x' + '00'.repeat(32),
    });
    return route.fulfill({
      json: Array.isArray(req) ? req.map(reply) : reply(req),
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  // The wallet refuses every transaction, so the test reads what it was asked to sign.
  await page.addInitScript(() => {
    window.sent = [];
    window.borrowRpc = (method, params) => {
      if (method === 'eth_estimateGas' || method === 'eth_blockNumber') return '0x5208';
      if (method !== 'eth_sendTransaction') return;
      window.sent.push(params[0]);
      throw Object.assign(Error('User rejected the request.'), { code: 4001 });
    };
  });
  await page.goto('/#yield/vaults/lagoon-usdc');
  await connect(page);
  const y = page.locator('#yieldPage');
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const asked = async (count, to, signature, amount) => {
    await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(count);
    const last = (await page.evaluate(() => window.sent)).at(-1);
    expect(last.to.toLowerCase()).toBe(to);
    expect(last.data.slice(0, 10)).toBe(id(signature).slice(0, 10));
    expect(last.data).toContain(word(amount));
    await expect(y).toContainText('Cancelled in your wallet');
  };
  await page.locator('#vaultAmt').fill('25.05');
  await y.getByRole('button', { name: 'Deposit 25.05 USDC' }).click();
  await asked(1, usdc, 'approve(address,uint256)', 25050000);
  expect((await page.evaluate(() => window.sent))[0].data).toContain(vault.contract.slice(2));

  Object.assign(responses, settled);
  await page.addInitScript((values) => (window.yieldCalls = values), settled);
  await page.reload();
  await expect(y).toContainText('Claim what has settled first');
  await expect(page.locator('#vaultGo')).toBeDisabled();
  await page.evaluate(() => window.sent.push({}));
  const mine = y.locator('[data-vault="lagoon-usdc"]');
  await mine.getByRole('button', { name: 'Withdraw', exact: true }).click();
  const shares = mine.getByLabel('Lagoon shares to withdraw');
  await expect(shares).toHaveValue('5');
  await shares.fill('6');
  await expect(mine).toContainText('You have 5 shares');
  await expect(mine.getByRole('button', { name: 'Request withdrawal' })).toBeDisabled();
  await shares.fill('1.5');
  await expect(mine).toContainText('$1.88');
  await mine.getByRole('button', { name: 'Request withdrawal' }).click();
  await asked(2, vault.contract, 'requestRedeem(uint256,address,address)', 1500000000000000000n);
  await mine.getByRole('button', { name: 'Claim USDC' }).click();
  await asked(3, vault.contract, 'withdraw(uint256,address,address)', 3000000);
  await mine.getByRole('button', { name: 'Claim shares' }).click();
  await asked(4, vault.contract, 'mint(uint256,address)', 2000000000000000000n);

  // A deposit that waits for its settlement has no shares yet. Home and Yield say how many it will be.
  for (const name of ['balanceOf(address)', 'maxMint(address)', 'maxWithdraw(address)'])
    responses[id(name).slice(0, 10)] = nothing;
  responses[id('pendingDepositRequest(uint256,address)').slice(0, 10)] = abi.encode(['uint256'], [2500000]);
  vault.settlements = [{ at: Date.UTC(2026, 11, 16, 12), kind: 'deposit', amount: 263, price: 1.02 }];
  await page.addInitScript((values) => (window.yieldCalls = values), responses);
  await page.reload();
  await expect(mine.locator('.line')).toContainText('About 2');
  await expect(mine.locator('.line')).toContainText('$2.50');
  await expect(mine).toContainText('You get about 2 shares then. The last one was on 16 Dec.');
  await page.locator('.side-nav [href="#home"]').click();
  const held = page.locator('[data-group="Yield"]');
  await expect(held).toContainText('1 deposit waiting');
  await held.locator('> button').click();
  await expect(held.locator('.inside')).toContainText('Deposit waiting on Ethereum');
  await expect(held.locator('.inside')).toContainText('About 2 shares at the next settlement');
  await expect(held).not.toContainText('0 shares');
});

test('Derive matches the public unsigned quote preview and rejects modified prices, sides or fees', async () => {
  const { params, instruments, debug } = JSON.parse(
    readFileSync(new URL('./yield-preview.json', import.meta.url)),
  );
  globalThis.window = {};
  try {
    const { checkLegs, verifiedAction } = await import('../src/terminal/yieldQuote.js');
    expect(verifiedAction(params, instruments, debug).data).toBe(debug.encoded_data);
    checkLegs(params.legs, params.legs);
    for (const change of [{ amount: '2' }, { direction: 'sell' }, { instrument_name: 'ETH-PERP' }]) {
      expect(() => checkLegs(params.legs, [{ ...params.legs[0], ...change }, ...params.legs.slice(1)])).toThrow();
    }
    for (const change of [
      { max_fee: '21' },
      { subaccount_id: 1 },
      { legs: params.legs.map((l) => ({ ...l, price: '1' })) },
    ]) {
      expect(() => verifiedAction({ ...params, ...change }, instruments, debug)).toThrow();
    }
  } finally {
    delete globalThis.window;
  }
});

test('Yield requests, reviews and cancels an atomic Derive quote with an isolated wallet', async ({ page }) => {
  const { params, debug, instruments } = JSON.parse(
    readFileSync(new URL('./yield-preview.json', import.meta.url)),
  );
  await injectWallets(page);
  await page.addInitScript(() => {
    window.mockQuote = true;
    window.yieldCalls = {};
  });
  const [call, put, perp] = params.legs;
  const row = {
    asset: 'BTC',
    venue: 'derive',
    slug: 'btc-derive',
    perp: 'short',
    expiry: expiry * 1000,
    open: true,
    apy: 0.14,
    apyStress: 0.02,
    breakevenFundingApr: 0.06,
    quote: { callName: call.instrument_name, putName: put.instrument_name, strike: 45000 },
    future: { name: perp.instrument_name, index: 44000 },
  };
  await page.route('**/api/yield/lockstep', (r) =>
    r.fulfill({ json: { markets: { updatedAt: Date.now(), rows: [row] } } }),
  );
  const seen = [];
  await page.route('**/api/derive/**', async (r) => {
    const req = r.request(),
      method = req.url().split('/').at(-1),
      body = req.postDataJSON();
    seen.push(method);
    const reply = (result) => r.fulfill({ json: { result } });
    if (method === 'get_risk_universes')
      return reply([
        {
          risk_universe_id: 1,
          managers: [{ margin_type: 'PM2', manager_id: 5, instruments: ['BTC-OPTION', 'BTC-PERP'] }],
        },
      ]);
    if (method === 'get_instrument') {
      const i = instruments.find((i) => i.instrument_name === body.instrument_name);
      const isPerp = i.instrument_name === perp.instrument_name;
      return reply({
        ...i,
        base_currency: 'BTC',
        quote_currency: 'USDC',
        risk_universe_id: 1,
        instrument_type: isPerp ? 'perp' : 'option',
        minimum_amount: '0.01',
        maximum_amount: '10',
        amount_step: '0.001',
        option_details: isPerp ? null : { expiry, strike: '45000', option_type: i.instrument_name.at(-1) },
      });
    }
    if (method === 'send_rfq') {
      expect(body.legs.map((l) => l.direction)).toEqual(['buy', 'sell', 'sell']);
      return reply({
        ...body,
        wallet: address,
        rfq_id: 'request',
        status: 'open',
        valid_until: Date.now() + 1800000,
      });
    }
    if (method === 'rfq_get_best_quote')
      return reply({
        is_valid: true,
        direction: 'buy',
        filled_pct: '0',
        estimated_total_cost: '-10',
        suggested_max_fee: params.max_fee,
        best_quote: { rfq_id: 'request', quote_id: 'quote', direction: 'sell', legs: params.legs },
      });
    if (method === 'execute_quote_debug') {
      const hash = TypedDataEncoder.hash(
        {
          name: 'Matching',
          version: '1.0',
          chainId: 1,
          verifyingContract: '0xeB8d770ec18DB98Db922E9D83260A585b9F0DeAD',
        },
        {
          Action: [
            'subaccountId uint256',
            'nonce uint256',
            'module address',
            'data bytes',
            'expiry uint256',
            'owner address',
            'signer address',
          ].map((pair) => {
            const [name, type] = pair.split(' ');
            return { name, type };
          }),
        },
        {
          subaccountId: 42,
          nonce: body.nonce,
          module: '0x9371352CCef6f5b36EfDFE90942fFE622Ab77F1D',
          data: debug.encoded_data,
          expiry: body.signature_expiry_sec,
          owner: address,
          signer: address,
        },
      );
      return reply({ ...debug, typed_data_hash: hash });
    }
    if (method === 'cancel_rfq') return reply('ok');
    return r.abort();
  });
  await page.goto('/#yield/explore/btc-derive');
  await connect(page);
  await page.getByRole('button', { name: 'Sign one quote with your wallet instead' }).click();
  const order = page.locator('[data-order]');
  await page.locator('#hedgeAmt').fill('100');
  await expect(order).toContainText('The smallest size here is 0.01 BTC');
  await page.locator('#hedgeAmt').fill('4430');
  await expect(order).toContainText('0.1 BTC in each trade');
  await order.getByRole('button', { name: 'Get a quote' }).click();
  await order.getByRole('button', { name: 'See the price' }).click();
  await expect(order).toContainText('Maximum fee$20.00');
  await expect(order).toContainText('Sell 0.1 BTC-PERP');
  await expect(order.getByRole('button', { name: 'Accept and open' })).toBeEnabled();
  await order.getByRole('button', { name: 'Cancel request' }).click();
  await expect(order).toContainText('Request cancelled');
  expect(seen).not.toContain('execute_quote');
  expect(
    await page.evaluate(() => window.requests.some(([, method]) => /signTypedData|sendTransaction/.test(method))),
  ).toBe(false);
});

test('the rail keeps its icons in view and names each section on hover', async ({ page }) => {
  await page.goto('/');
  const side = page.locator('#side');
  await expect(side.getByRole('navigation').getByRole('link')).toHaveCount(6);
  await expect(side.locator('.side-nav a')).toHaveText([
    'Home',
    'Yield',
    'Credit',
    'Perps',
    'Options',
    'Swap & Bridge',
  ]);
  expect((await side.boundingBox()).width).toBe(76);
  await side.hover();
  await expect.poll(async () => (await side.boundingBox()).width).toBe(216);
  await side.getByRole('link', { name: 'Credit' }).click();
  await expect(page.locator('#pageTitle')).toHaveText('Credit');
  await page.setViewportSize({ width: 390, height: 640 });
  await side.getByRole('link', { name: 'Swap & Bridge' }).click();
  await expect(page.locator('#swFromTok')).toBeVisible();
});

test('main sections fit phones, tablets and desktop widths', async ({ page }) => {
  await page.goto('/');
  for (const [hash, selector] of [
    ['home', '#homeConnect'],
    ['lend', '#lendRoute .best'],
    ['borrow', '#borrowRoute .best'],
    ['pt', '#ptRoute .best'],
    ['leverage', '#levRoute .best'],
    ['perps', '#ppPickBtn'],
    ['options', '#optionsPage'],
    ['options/down', '#optionsPage'],
    ['options/ladder', '#chainPage'],
    ['options/calls', '#optionsPage'],
    ['options/puts', '#optionsPage'],
    ['swap', '#swFromTok'],
    ['yield', '#yieldPage'],
    ['yield/explore', '#yieldPage'],
  ]) {
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hash);
    await expect(page.locator(selector).first()).toBeVisible();
    for (const width of [320, 390, 768, 901, 1024, 1181, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      // A chart takes one more frame to follow the new width.
      const overflow = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('html, .modes, .panel-h, .line, .holding, .foot, .did')]
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.id || el.className || el.tagName),
        );
      await expect.poll(overflow, hash + ' at ' + width).toEqual([]);
    }
  }
});

test('Rewards show their token and end date, and the claim stays on Merkl', async ({ page }) => {
  const merkl = { tokens: ['MORPHO'], apr: 0.03, endsAt: expiry, description: 'Eligible depositors only.' };
  await page.route('**/api/rates', (route) =>
    route.fulfill({
      json: {
        ...market.rates,
        updatedAt: Date.now(),
        lend: market.rates.lend.map((r, i) => (i === 1 ? { ...r, side: 'lend', merkl } : r)),
      },
    }),
  );
  await injectWallets(page);
  await page.goto('/#lend');
  await expect(page.locator('#lendMerkl')).toHaveText('With rewards (1)');
  await page.locator('#lendMerkl').click();
  await expect(page.locator('#lendRoute .line.best')).toContainText('Felix USDC');
  await expect(page.locator('#lendRoute .line.best')).toContainText('Plus 3.00% in MORPHO until');
  await page.locator('#lendMerkl').click();
  await expect(page.locator('#lendRoute .line.best')).toContainText('Gauntlet USDC');
  await markets(page, '#lendRoute').nth(1).click();
  await page.locator('#lendAmt').fill('123');
  await expect(page.locator('#lendRoute .line.best')).toContainText('Felix USDC');
  await page.goto('/#portfolio');
  await connect(page);
  await expect(page.locator('#hRewards')).toContainText('$4.00 of rewards is ready to claim');
  await expect(page.locator('#hRewards a')).toHaveAttribute('href', 'https://app.merkl.xyz/users/' + address);
  await expect(page.locator('#hRewards a')).toContainText('Claim on Merkl');
});
test('waits for balances, hides dust without changing net worth and selects a funded source', async ({ page }) => {
  let finish;
  const response = new Promise((resolve) => {
    finish = resolve;
  });
  await page.route('**/api/portfolio/tokens', async (route) => {
    await response;
    await route.fulfill({ json: { 1: [{ ...token(1), logoURI: 'https://assets.coingecko.com/fixture.png' }] } });
  });
  await injectWallets(page);
  await page.addInitScript((owner) => {
    const day = (ago) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
    const days = [
      { day: day(9), net: 90, Wallet: 90 },
      { day: day(1), net: 95, Wallet: 95 },
    ];
    localStorage.setItem('vess-history:' + owner, JSON.stringify(days));
  }, address);
  await page.goto('/#portfolio');
  await connect(page);
  await expect(page.locator('#hNet .bone')).toBeVisible();
  await expect(page.locator('#homeView')).not.toContainText('$');
  finish();
  const wallet = page.locator('[data-group="Wallet"]');
  await wallet.locator('> button').click();
  await expect(wallet).toContainText('99 USDC');
  await expect(wallet).not.toContainText('SMALL');
  const net = await page.locator('#hNet').innerText();
  await wallet.getByRole('button', { name: 'Show 1 small balance' }).click();
  await expect(wallet).toContainText('SMALL');
  await expect(page.locator('#hNet')).toHaveText(net);
  // An incomplete scan must not be written into the history, but earlier days still draw the chart.
  await expect(page.locator('.notice').first()).toContainText('Some balances are missing');
  await expect(page.locator('.plot')).toBeVisible();
  // Every value sits on its own day, also when the days between them were missed.
  await expect(page.locator('.worth .dates span').first()).toHaveText(
    new Date(Date.now() - 9 * 864e5).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }),
  );
  expect(await page.evaluate((a) => JSON.parse(localStorage.getItem('vess-history:' + a)).length, address)).toBe(
    2,
  );
  await page.goto('/#lend');
  // It starts from what the wallet holds, wherever that is.
  await expect(page.locator('#lendPage')).toContainText('You have 99 USDC');
  await expect(page.locator('#lendAmt')).toHaveValue('96.03');
  await page.locator('#lendGo').click();
  await expect(page.locator('#fundChain')).toHaveText('Ethereum');
  await expect(page.locator('#fundToken')).toContainText('USDC');
  await page.locator('#fundToken').click();
  await expect(page.locator('#fundTokenMenu button').first()).toContainText('$99.00');
  await page.locator('#fundTokenMenu input').fill(token(1).address);
  await expect(page.locator('#fundTokenMenu button')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#fundDialog')).toBeVisible();
  await page.locator('#fundChain').click();
  await expect(page.locator('#fundChainMenu button').first()).toContainText('$99.50');
  await page.locator('#fundChainMenu input').fill('Arbitrum');
  await page.locator('#fundChainMenu button').click();
  await expect(page.locator('#fundChain')).toHaveText('Arbitrum');
  await expect(page.locator('#fundChain img')).toHaveAttribute('src', '/networks/42161.svg');
  await expect(page.locator('#fundToken')).toContainText('0xaf88');
});

test('Home reads the portfolio again without reloading the page, and keeps the figures until then', async ({
  page,
}) => {
  let held = '99000000',
    wait = null;
  await page.route('https://api.routescan.io/**', async (route) => {
    await wait;
    await route.fulfill({
      json: {
        items: [
          {
            chainId: '1',
            tokenAddress: '0x' + 'ab'.repeat(20),
            tokenDecimals: 6,
            tokenQuantity: held,
            tokenPrice: '1',
            tokenSymbol: 'USDC',
          },
        ],
      },
    });
  });
  await injectWallets(page);
  await page.goto('/#portfolio');
  await expect(page.locator('.again')).toHaveCount(0);
  await connect(page);
  const again = page.locator('.again');
  await expect(again).toHaveText(/^Updated \d/);
  // 99 USDC and what is on the exchanges.
  await expect(page.locator('#hNet')).toHaveText('$254');
  held = '250000000';
  let finish;
  wait = new Promise((done) => (finish = done));
  await again.click();
  await expect(again).toHaveText('Updating');
  await expect(again).toBeDisabled();
  await expect(page.locator('#hNet')).toHaveText('$254');
  finish();
  await expect(page.locator('#hNet')).toHaveText('$405');
  await expect(again).toHaveText(/^Updated \d/);
});
test('Credit and Swap show funded networks first and preserve exact wallet units', async ({ page }) => {
  await injectWallets(page);
  await page.route('https://api.routescan.io/**', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            chainId: '1',
            tokenAddress: zero,
            tokenDecimals: 18,
            tokenSymbol: 'ETH',
            tokenQuantity: '1234567890123456789',
            tokenPrice: '2000',
          },
          {
            chainId: '42161',
            tokenAddress: token(42161).address,
            tokenDecimals: 6,
            tokenSymbol: 'USDC',
            tokenQuantity: '1000001',
            tokenPrice: '1',
          },
          {
            chainId: '8453',
            tokenAddress: token(8453).address,
            tokenDecimals: 6,
            tokenSymbol: 'USDC',
            tokenQuantity: '1',
          },
        ],
      },
    }),
  );
  const arbitrum = {
    ...market.rates.lend.find((r) => r.tx.kind === 'aave'),
    chainId: 42161,
    chain: 'Arbitrum',
    asset: token(42161),
    tx: { kind: 'aave', pool: '0x794a61358d6845594f94dc1db02a252b5b4814ad' },
  };
  await page.route('**/api/rates', (route) =>
    route.fulfill({ json: { ...market.rates, lend: [...market.rates.lend, arbitrum] } }),
  );
  await page.goto('/#lend');
  await connect(page);
  // Credit starts from the biggest holding and lists the rest of the wallet before anything else.
  await expect(page.locator('#lendAmt')).toHaveValue('1');
  await expect(page.locator('#lendRoute .line.best')).toContainText('Your USDC is here');
  await page.locator('#lendAsset').click();
  await expect(page.locator('.picker-menu:popover-open p')).toHaveText(['In your wallet', 'Needs a swap first']);
  await page.keyboard.press('Escape');
  await page.locator('#lendDD').click();
  const first = page.locator('#lendDDMenu button').first();
  await expect(first).toContainText('1.234567890123456789 ETH');
  await expect(first).toContainText('$2,469.14');
  await first.click();
  await expect(page.locator('#lendDD')).toContainText('Ethereum');
  await page.locator('#lendDD').click();
  await expect(page.locator('#lendDDMenu button').first()).toContainText('$2,469.14');
  await page.keyboard.press('Escape');
  await page.goto('/#borrow');
  await page.locator('#chainDD').click();
  await page.locator('#chainDDMenu input').fill('celo');
  await page.locator('#chainDDMenu input').press('Enter');
  await expect(page.locator('#chainDD')).toContainText('Celo');
  await page.goto('/#swap');
  await page.locator('#swFromTok').click();
  const nets = page.locator('#swChains button');
  await expect(nets.first()).toContainText('Ethereum');
  await expect(nets.nth(1)).toContainText('$1.00');
  await expect(nets.nth(2)).toContainText('Unpriced');
  await nets.first().click();
  await expect(page.locator('#swToks button').first()).toContainText('1.234567890123456789');
  await expect(page.locator('#swToks button').nth(1)).not.toContainText('1.000001');
  await page.locator('#swPickClose').click();
  await page.goto('/#home');
  await page.locator('[data-group="Wallet"] > button').click();
  await expect(page.locator('[data-group="Wallet"]')).toContainText('1.23457 ETH');
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('/#lend');
  await page.locator('#lendDD').click();
  await expect(page.locator('#lendDDMenu')).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#lendDDMenu').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});

test('every supported network has a local, decodable logo without provider metadata', async ({ page }) => {
  const networks = Object.keys(LIFI_ROUTERS).map((id) => ({
    id: Number(id),
    name: 'Network ' + id,
    mainnet: true,
  }));
  await page.route('https://li.quest/v1/chains**', (route) => route.fulfill({ json: { chains: networks } }));
  await page.goto('/#swap');
  await expect(page.locator('#swRoute')).toContainText('Best route');
  await page.locator('#swFromTok').click();
  await expect(page.locator('#swFromTok .c img')).toHaveAttribute('src', '/networks/42161.svg');
  const icons = page.locator('#swChains [data-chain] img');
  await expect(icons).toHaveCount(networks.length);
  const failed = await icons.evaluateAll(async (images) => {
    const invalid = [];
    for (const image of images) image.loading = 'eager';
    await Promise.all(
      images.map(async (image) => {
        const id = image.closest('[data-chain]').dataset.chain;
        await image.decode().catch(() => {});
        if (image.getAttribute('src') !== '/networks/' + id + '.svg' || !image.naturalWidth) invalid.push(id);
      }),
    );
    return invalid;
  });
  expect(failed).toEqual([]);
});

async function borrowFixture(page) {
  await injectWallets(page);
  const [aave, fluid] = market.rates.rates;
  const rates = [
    {
      ...aave,
      chainId: 1,
      chain: 'Ethereum',
      asset: token(1),
      market: 'Aave Ethereum',
      tx: { kind: 'aave', pool: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2' },
      collateral: { ...aave.collateral, address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' },
    },
    {
      ...fluid,
      chainId: 1,
      chain: 'Ethereum',
      asset: token(1),
      collateral: { ...eth(1), address: '0x' + 'ee'.repeat(20) },
    },
  ];
  await page.route('**/api/rates', (route) => route.fulfill({ json: { ...market.rates, rates } }));
  await page.goto('/#borrow');
  await connect(page);
  await page.locator('#amount').fill('500');
  await page.locator('#collateral').fill('1');
  await page.evaluate(() => {
    window.borrowRpc = (method, params) => {
      if (method === 'eth_call' && params[0].data.startsWith('0x70a08231'))
        return '0x' + 250000000000000000n.toString(16).padStart(64, '0');
      if (method === 'eth_getBalance') return '0x' + 500000000000000000n.toString(16);
      if (method === 'wallet_switchEthereumChain') return null;
    };
  });
}
test('Borrow checks ETH plus WETH before asking the wallet for any approvals', async ({ page }) => {
  await borrowFixture(page);
  await page.locator('#borrowGo').click();
  await expect(page.locator('#fundTarget')).toContainText('0.25 ETH more on Ethereum');
  expect(await page.evaluate(() => window.requests.some(([, m]) => /switch|sign|send|Capabilities/.test(m)))).toBe(
    false,
  );
  await page.locator('#fundClose').click();
  await page.locator('#collateral').fill('0.7');
  await page.evaluate(() => {
    const read = window.borrowRpc;
    window.borrowRpc = (method, params) => {
      if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } };
      if (method === 'wallet_sendCalls') {
        window.calls = params[0].calls;
        throw Error('Simulated cancellation');
      }
      return read(method, params);
    };
  });
  await page.locator('#borrowGo').click();
  await expect.poll(() => page.evaluate(() => window.calls?.length)).toBe(4);
  expect(await page.evaluate(() => BigInt(window.calls[0].value).toString())).toBe('450000000000000000');
  await expect(page.locator('#fundDialog')).toBeHidden();
});
test('Borrow waits for consent before a wallet upgrade and never retries a rejected batch', async ({ page }) => {
  await borrowFixture(page);
  await page.locator('#collateral').fill('0.7');
  await page.evaluate(() => {
    const read = window.borrowRpc;
    window.borrowRpc = (method, params) => {
      if (method === 'eth_getCode') return '0x';
      if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'ready' } } };
      if (method === 'wallet_sendCalls') {
        window.bundle = params[0];
        throw Object.assign(Error('User rejected upgrade'), { code: 5750 });
      }
      return read(method, params);
    };
  });
  await page.locator('#borrowGo').click();
  await expect(page.locator('#reviewTitle')).toHaveText('Enable wallet batching');
  expect(await page.evaluate(() => window.bundle)).toBeUndefined();
  await page.locator('#reviewAccept').click();
  await expect.poll(() => page.evaluate(() => window.bundle?.calls.length)).toBe(4);
  expect(await page.evaluate(() => window.bundle)).toMatchObject({
    atomicRequired: true,
    from: address,
    chainId: '0x1',
  });
  await expect(page.locator('#borrowGo')).toBeEnabled();
  expect(
    await page.evaluate(() => window.requests.filter(([, m]) => /send|sign/i.test(m)).map(([, m]) => m)),
  ).toEqual(['wallet_sendCalls']);
});

test('Unknown wallet code cannot enable smart signing or start separate Borrow transactions silently', async ({
  page,
}) => {
  await borrowFixture(page);
  await page.locator('#collateral').fill('0.7');
  await page.evaluate(() => {
    const read = window.borrowRpc;
    window.borrowRpc = (method, params) => {
      if (method === 'eth_getCode')
        return params[0].toLowerCase() === '0x' + '33'.repeat(20)
          ? '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b'
          : '0xdeadbeef';
      return read(method, params);
    };
  });
  await page.locator('#borrowGo').click();
  await expect(page.locator('#reviewAccept')).toHaveText('Continue with 4 transactions');
  await page.locator('#reviewDialog button[value=cancel]').click();
  expect(await page.evaluate(() => window.requests.some(([, m]) => /send|sign/i.test(m)))).toBe(false);
});

test('A collateral transfer returns to the exact Borrow market for review without opening a loan', async ({
  page,
}) => {
  await page.route('https://api.routescan.io/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        items: [
          {
            chainId: '1',
            tokenAddress: token(1).address,
            tokenDecimals: 6,
            tokenSymbol: 'USDC',
            tokenQuantity: '1200000000',
            tokenPrice: '1',
          },
        ],
      },
    }),
  );
  await borrowFixture(page);
  const hash = '0x' + '12'.repeat(32),
    router = LIFI_ROUTERS[1],
    floor = '500000000000000000';
  await page.route('https://li.quest/v1/quote**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    const input = query.get('fromAmount');
    return route.fulfill({
      json: {
        action: {
          fromChainId: 1,
          toChainId: 1,
          fromAddress: address,
          toAddress: address,
          fromToken: token(1),
          toToken: eth(1),
          fromAmount: input,
          slippage: 0.005,
        },
        estimate: { approvalAddress: router, toAmount: floor, toAmountMin: input === '1000000' ? '1' : floor },
        transactionRequest: { from: address, to: router, chainId: 1, data: '0x12345678', value: '0' },
        tool: 'fixture',
      },
    });
  });
  await page.route('https://li.quest/v1/status**', (route) =>
    route.fulfill({
      json: {
        status: 'DONE',
        substatus: 'COMPLETED',
        fromAddress: address,
        toAddress: address,
        sending: { chainId: 1, txHash: hash },
        receiving: { chainId: 1, txHash: hash, token: eth(1), amount: floor },
      },
    }),
  );
  await page.evaluate(
    ({ address, hash, router }) => {
      const read = window.borrowRpc;
      window.borrowRpc = (method, params) => {
        if (method === 'eth_call') {
          const sig = params[0].data.slice(0, 10);
          if (sig === '0x313ce567') return '0x' + '6'.padStart(64, '0');
          if (sig === '0xdd62ed3e') return '0x' + 'ff'.repeat(32);
        }
        if (method === 'eth_estimateGas') return '0x10000';
        if (method === 'eth_blockNumber') return '0x2';
        if (method === 'eth_sendTransaction') return hash;
        if (method === 'eth_getTransactionByHash')
          return {
            hash,
            from: address,
            to: router,
            nonce: '0x1',
            gas: '0x20000',
            gasPrice: '0x1',
            value: '0x0',
            input: '0x12345678',
            v: '0x25',
            r: '0x1',
            s: '0x2',
            chainId: '0x1',
          };
        return read(method, params);
      };
    },
    { address, hash, router },
  );
  await markets(page, '#borrowRoute').filter({ hasText: 'Fluid' }).click();
  await page.locator('#borrowGo').click();
  await expect(page.locator('#fundTarget')).toContainText('0.5 ETH more on Ethereum');
  await page.locator('#fundAmt').fill('1201');
  await expect(page.locator('#fundGo')).toHaveText('Not enough USDC');
  await expect(page.locator('#fundBalance')).toHaveText('You have 1,200 USDC');
  await expect(page.locator('#fundBalance')).toHaveClass('bad');
  await expect(page.locator('#fundGo')).toBeDisabled();
  await page.locator('#fundAmt').fill('1');
  await expect(page.locator('#fundStatus')).toContainText('At least 0.5 ETH');
  await expect(page.locator('#fundGo')).toBeDisabled();
  await page.locator('#fundAmt').fill('1100');
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundGo')).toContainText('Confirm 1100 USDC');
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundGo')).toHaveText('Review loan');
  await page.reload();
  await expect(page.locator('#borrowRoute .line.best')).toBeVisible();
  await page.locator('#fundTrack').click();
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundDialog')).toBeHidden();
  await expect(page.locator('#amount')).toHaveValue('500');
  await expect(page.locator('#borrowRoute .line.best')).toContainText('Fluid');
  await expect(page.locator('#collateral')).toHaveValue('1');
  expect(await page.evaluate(() => window.requests.some(([, m]) => /sign|send|Capabilities/.test(m)))).toBe(false);
});

test('Borrow checks collateral on the market network before switching the wallet', async ({ page }) => {
  await injectWallets(page);
  await page.route('https://forno.celo.org/**', (route) => {
    const body = route.request().postDataJSON();
    const reply = ({ id, method }) => ({
      id,
      jsonrpc: '2.0',
      result: method === 'eth_chainId' ? '0xa4ec' : '0x' + 400000000000000000n.toString(16).padStart(64, '0'),
    });
    return route.fulfill({ json: Array.isArray(body) ? body.map(reply) : reply(body) });
  });
  await page.goto('/#borrow');
  await connect(page);
  await page.locator('#amount').fill('500');
  await page.locator('#collateral').fill('1');
  await page.locator('#borrowGo').click();
  await expect(page.locator('#fundTarget')).toContainText('0.6 WETH more on Celo to borrow 500 USDC');
  expect(await page.evaluate(() => window.requests.some(([, m]) => /switch|sign|send|Capabilities/.test(m)))).toBe(
    false,
  );
});

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const selector = (signature) => id(signature).slice(0, 10);
test('An open loan can be repaid in part, and the wallet gets exactly that amount', async ({ page }) => {
  await injectWallets(page);
  const usdc = { ...token(1), address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', usd: 1 },
    wbtc = { symbol: 'WBTC', decimals: 8, address: '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', usd: 50000 },
    tuple = '(address,address,address,address,uint256)';
  const loan = {
    protocol: 'Morpho',
    chainId: 1,
    chain: 'Ethereum',
    market: 'WBTC / USDC',
    apy: 0.04,
    ltv: 0.8,
    lt: 0.86,
    colApy: 0,
    liquidityUsd: 9e6,
    asset: usdc,
    collateral: wbtc,
    tx: {
      kind: 'morpho',
      morpho: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
      marketParams: {
        loanToken: usdc.address,
        collateralToken: wbtc.address,
        oracle: '0x' + '55'.repeat(20),
        irm: '0x' + '66'.repeat(20),
        lltv: '860000000000000000',
      },
    },
  };
  await page.route('**/api/rates', (route) =>
    route.fulfill({ json: { ...market.rates, loans: [...market.rates.rates, loan] } }),
  );
  // The network itself, asked for one balance at a time.
  for (const host of ['https://eth.drpc.org/**', 'https://ethereum-rpc.publicnode.com/**'])
    await page.route(host, (route) => {
      const body = route.request().postDataJSON(),
        list = [body].flat(),
        balance = selector('balanceOf(address)');
      if (!list.every((r) => r.method === 'eth_chainId' || r.params?.[0]?.data?.startsWith(balance)))
        return route.abort();
      const reply = (r) => ({
        id: r.id,
        jsonrpc: '2.0',
        result: r.method === 'eth_chainId' ? '0x1' : '0x' + 5000000000n.toString(16).padStart(64, '0'),
      });
      return route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: Array.isArray(body) ? list.map(reply) : reply(body),
      });
    });
  await page.goto('/#borrow');
  await page.evaluate(
    ({ position, state, balance, allowance, loans }) => {
      window.borrowRpc = (method, params) => {
        const sig = params?.[0]?.data?.slice(0, 10);
        if (method === 'eth_call' && sig === position.sig) return position.data;
        if (method === 'eth_call' && sig === state.sig) return state.data;
        if (method === 'eth_call' && sig === balance) return '0x' + 5000000000n.toString(16).padStart(64, '0');
        if (method === 'eth_call' && sig === allowance) return '0x' + '0'.repeat(64);
        if (method === 'wallet_switchEthereumChain') return null;
        if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } };
        if (method === 'wallet_sendCalls') {
          window.calls = params[0].calls;
          throw Error('Simulated cancellation');
        }
        return loans;
      };
    },
    {
      // half a WBTC locked, 10,000 USDC owed
      position: {
        sig: selector('position(bytes32,address)'),
        data: '0x' + word(0) + word(10000000000000000n) + word(50000000),
      },
      state: {
        sig: selector('market(bytes32)'),
        data: '0x' + word(0) + word(0) + word(1000000000000n) + word(1000000000000000000n) + word(0) + word(0),
      },
      balance: selector('balanceOf(address)'),
      allowance: selector('allowance(address,address)'),
    },
  );
  await connect(page);
  const row = page.locator('#tab-positions button.line');
  await expect(row).toContainText('10,000 USDC');
  await expect(row).toContainText('0.5 WBTC');
  await expect(row).toContainText('$23,256');
  await row.click();
  const manage = page.locator('#tab-positions .manage');
  // The wallet holds 5,000. For more than that there is a way to bring it over.
  await page.locator('#loanAmt').fill('7000');
  await expect(manage.locator('.need')).toContainText('You need 2,000 more USDC on Ethereum');
  await manage.locator('.foot .go').click();
  await expect(page.locator('#fundTitle')).toHaveText('Get USDC on Ethereum');
  await page.locator('#fundClose').click();
  await page.locator('#loanAmt').fill('4000');
  await expect(manage.locator('.need')).toHaveCount(0);
  await expect(manage).toContainText('10,000 to 6,000 USDC');
  await expect(manage).toContainText('$23,256 to $13,953');
  await manage.getByRole('button', { name: 'Pay back' }).last().click();
  await expect.poll(() => page.evaluate(() => window.calls?.length)).toBe(2);
  const [approval, repay] = await page.evaluate(() => window.calls);
  const abi = AbiCoder.defaultAbiCoder();
  expect(BigInt(abi.decode(['address', 'uint256'], '0x' + approval.data.slice(10))[1])).toBe(4000000000n);
  expect(repay.data.slice(0, 10)).toBe(selector(`repay(${tuple},uint256,uint256,address,bytes)`));
  const [, assets, shares, owner] = abi.decode(
    [tuple, 'uint256', 'uint256', 'address', 'bytes'],
    '0x' + repay.data.slice(10),
  );
  expect([assets, shares, owner.toLowerCase()]).toEqual([4000000000n, 0n, address]);
  // More than the lender allows is stopped before the wallet opens.
  await manage.getByRole('button', { name: 'Borrow more' }).first().click();
  await page.locator('#loanAmt').fill('12000');
  await expect(manage).toContainText('That is more than this loan allows');
  await expect(manage.locator('.go')).toBeDisabled();

  // Home names the protocol and what was done there, once it is confirmed. Approvals are left out.
  const hash = '0x' + 'ab'.repeat(32);
  await page.evaluate((hash) => {
    const before = window.borrowRpc;
    window.borrowRpc = (method, params) =>
      method === 'wallet_sendCalls'
        ? { id: '0x1' }
        : method === 'wallet_getCallsStatus'
          ? { status: 200, receipts: [{ status: '0x1', transactionHash: hash }] }
          : before(method, params);
  }, hash);
  await page.locator('.side-nav [href="#home"]').click();
  await expect(page.locator('#activity')).toHaveCount(0);
  await page.goBack();
  await manage.getByRole('button', { name: 'Pay back' }).first().click();
  await page.locator('#loanAmt').fill('4000');
  await manage.getByRole('button', { name: 'Pay back' }).last().click();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).join())).toContain('vess-activity');
  await page.locator('.side-nav [href="#home"]').click();
  const did = page.locator('#activity .did');
  await expect(did).toHaveCount(1);
  await expect(did).toContainText('Morpho');
  await expect(did).toContainText('Paid back 4,000 USDC');
  await expect(did).toHaveAttribute('href', 'https://etherscan.io/tx/' + hash);
  // It is still there after a reload, and gone with the wallet.
  await page.reload();
  await expect(did).toHaveCount(1);
  await page.locator('#disconnect').click();
  await expect(did).toHaveCount(0);
});

test('A Hyperliquid position shows on Home once and can be closed after a reload', async ({ page }) => {
  await injectWallets(page);
  const info = {
    userAbstraction: 'unifiedAccount',
    spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '12.4', hold: '1.67' }] },
    clearinghouseState: {
      time: Date.now(),
      marginSummary: { accountValue: '0' },
      withdrawable: '0',
      assetPositions: [
        {
          type: 'oneWay',
          position: {
            coin: 'ETH',
            szi: '0.02',
            entryPx: '1990',
            positionValue: '40',
            unrealizedPnl: '0.2',
            returnOnEquity: '0.1',
            liquidationPx: '1500',
            marginUsed: '2',
            leverage: { type: 'cross', value: 20 },
          },
        },
      ],
    },
  };
  await page.route('https://api.hyperliquid.xyz/info', (route) => {
    const { type, dex } = route.request().postDataJSON();
    if (!info[type]) return route.fallback();
    return route.fulfill({
      json: dex && type === 'clearinghouseState' ? { ...info[type], assetPositions: [] } : info[type],
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.goto('/#home');
  await connect(page);
  const perps = page.locator('[data-group="Perps"]');
  await expect(perps).toContainText('1 position');
  await expect(perps.locator('> button')).toContainText('$12');
  await perps.locator('> button').click();
  await expect(perps).toContainText('Long ETH, 20×');
  await expect(perps).toContainText('10.4 USDC');

  // Without a trading key the button asks for one instead of being greyed out.
  await page.locator('.side-nav [href="#perps"]').click();
  const close = page.locator('#ppRows [data-cp]');
  await expect(close).toBeEnabled();
  await close.click();
  await expect
    .poll(() => page.evaluate(() => window.requests.some(([, m]) => /signTypedData/i.test(m))))
    .toBe(true);
  // Fees show before a size is entered, and only the open market is marked in the list.
  await page.locator('#ppVenueBtn').click();
  await expect(page.locator('#ppVenues .t-row').first()).toContainText('%');
  await page.keyboard.press('Escape');
  await page.locator('#ppPickBtn').click();
  await expect(page.locator('#ppPkRows .kb')).toHaveCount(0);
  await expect(page.locator('#ppPkRows [aria-selected=true]')).toHaveCount(1);
});

test('Perps sits in the same column as Credit and the size drives the margin', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 930 });
  const column = (selector) =>
    page.locator(selector).evaluate((e) => [e.getBoundingClientRect().left, e.getBoundingClientRect().width]);
  await page.goto('/#lend');
  const credit = await column('#lendPage .pair');
  await page.locator('.side-nav [href="#perps"]').click();
  await page.locator('#ppUnit').getByRole('button', { name: 'USD' }).click();
  await page.locator('#ppSz').fill('5000');
  await expect(page.locator('#ppMargin')).toHaveText('$1,000');
  expect(await column('#ppTicket .pair')).toEqual(credit);
  await expect(page.locator('#ppGo')).toBeInViewport({ ratio: 1 });
  await page.locator('#ppQuick').getByRole('button', { name: '10,000' }).click();
  await expect(page.locator('#ppMargin')).toHaveText('$2,000');
  await expect(page.locator('#perpsView .figure-in span')).toHaveText('10,000');
  await page.locator('#ppSide').getByRole('button', { name: 'Short' }).click();
  await expect(page.locator('#ppSum')).toContainText('$2,360');

  // Hyperliquid only takes whole numbers, so the slider is all there is.
  await expect(page.getByLabel('Leverage, typed')).toBeHidden();
  await page.locator('#ppLev').press('ArrowRight');
  await expect(page.locator('#ppLevN')).toHaveText('6×');
  await page.locator('#ppLev').press('ArrowLeft');
  await expect(page.locator('#ppLevN')).toHaveText('5×');

  // The size can be typed in the asset instead, and the dollars follow.
  await expect(page.locator('#ppEqv')).toHaveText('5 ETH');
  await page.locator('#ppUnit').getByRole('button', { name: 'ETH' }).click();
  await expect(page.locator('#ppSz')).toHaveValue('5');
  await expect(page.locator('#ppEqv')).toHaveText('$10,000.00');
  await expect(page.locator('#ppMargin')).toHaveText('$2,000');
  await page.locator('#ppSz').fill('1.5');
  await expect(page.locator('#ppEqv')).toHaveText('$3,000.00');
  await expect(page.locator('#ppMargin')).toHaveText('$600');
  await page.locator('#ppQuick').getByRole('button', { name: '$1,000', exact: true }).click();
  await expect(page.locator('#ppSz')).toHaveValue('0.5');
  await page.locator('#ppUnit').getByRole('button', { name: 'USD' }).click();
  await expect(page.locator('#ppSz')).toHaveValue('1000');
  // The choice is remembered.
  await page.locator('#ppUnit').getByRole('button', { name: 'ETH' }).click();
  await page.reload();
  await expect(page.locator('#ppUnit [aria-pressed=true]')).toHaveText('ETH');
  await expect(page.locator('#ppSz')).toHaveValue('3');
});

test('Without a wallet Perps starts from 0.1 BTC, and other markets from a round amount', async ({ page }) => {
  await injectWallets(page);
  const at = (px) => ({
    markPx: px,
    midPx: px,
    oraclePx: px,
    prevDayPx: px,
    funding: '0',
    dayNtlVlm: '500000',
    openInterest: '900',
  });
  await page.route('https://api.hyperliquid.xyz/info', (route) =>
    route.request().postDataJSON().type === 'metaAndAssetCtxs'
      ? route.fulfill({
          json: [
            {
              universe: [
                { name: 'BTC', szDecimals: 5, maxLeverage: 40 },
                { name: 'ETH', szDecimals: 4, maxLeverage: 25 },
              ],
            },
            [at('80000'), at('1423.8')],
          ],
          headers: { 'access-control-allow-origin': '*' },
        })
      : route.fallback(),
  );
  await page.goto('/#perps');
  await expect(page.locator('#ppCoin')).toHaveText('BTC');
  await expect(page.locator('#ppSz')).toHaveValue('0.1');
  await expect(page.locator('#ppUnit [aria-pressed=true]')).toHaveText('BTC');
  await expect(page.locator('#ppEqv')).toHaveText('$8,000.00');
  await expect(page.locator('#ppMargin')).toHaveText('$1,600');
  await page.locator('#ppPickBtn').click();
  await page.locator('#ppSearch').fill('ETH');
  await page.locator('#ppPkRows').getByText('ETH', { exact: true }).first().click();
  await expect(page.locator('#ppCoin')).toHaveText('ETH');
  await expect(page.locator('#ppSz')).toHaveValue('4');
  // The market opened where it can be traded, not on a cheaper venue that is view only.
  await expect(page.locator('#ppVenueBtn')).toContainText(/Hyperliquid|GMX|gTrade/);
  await expect(page.locator('#ppTicket')).toBeVisible();
  // A connected account can trade right away, so it never starts with an example in the box.
  await connect(page);
  await expect(page.locator('#ppSz')).toHaveValue('');
});

test('One Hyperliquid approval lasts across reloads: open, close and cancel without asking the wallet again', async ({
  page,
}) => {
  globalThis.window ??= globalThis;
  const { HL } = await import('../src/terminal/hl.js');
  await injectWallets(page);
  await page.addInitScript(() => {
    window.borrowRpc = (method, params) => {
      if (method !== 'eth_signTypedData_v4') return;
      const asked = JSON.parse(sessionStorage.getItem('asked') || '[]');
      sessionStorage.setItem('asked', JSON.stringify([...asked, JSON.parse(params[1]).primaryType]));
      return '0x' + '11'.repeat(32) + '22'.repeat(32) + '1b';
    };
  });
  let agent = null;
  let builderFee = 0;
  let position = '0.02';
  let orders = [{ coin: 'ETH', side: 'B', sz: '0.01', limitPx: '1500', oid: 77, orderType: 'Limit' }];
  const sent = [];
  const json = (route, body) => route.fulfill({ json: body, headers: { 'access-control-allow-origin': '*' } });
  await page.route('https://api.hyperliquid.xyz/exchange', (route) => {
    const { action, nonce, signature } = route.request().postDataJSON();
    if (action.type === 'approveAgent') agent = action.agentAddress === ZeroAddress ? null : action.agentAddress;
    else if (action.type === 'approveBuilderFee') builderFee = 100;
    else {
      // Every order must carry a signature from the approved key.
      const signer = verifyTypedData(
        { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: ZeroAddress },
        {
          Agent: [
            { name: 'source', type: 'string' },
            { name: 'connectionId', type: 'bytes32' },
          ],
        },
        { source: 'a', connectionId: HL.actionHash(action, null, nonce, null) },
        signature,
      );
      if (signer.toLowerCase() !== agent)
        return json(route, { status: 'err', response: 'User or API Wallet ' + signer + ' does not exist.' });
    }
    sent.push(action);
    if (action.type === 'cancel') {
      const gone = action.cancels.map((c) => c.o);
      orders = orders.filter((o) => !gone.includes(o.oid));
    }
    if (action.type !== 'order') return json(route, { status: 'ok', response: { type: 'default' } });
    if (action.grouping === 'positionTpsl') {
      const exits = action.orders.map(({ t: { trigger } }, i) => ({
        coin: 'ETH',
        oid: 100 * sent.length + i,
        side: 'A',
        sz: '0.02',
        limitPx: '1',
        isTrigger: true,
        isPositionTpsl: true,
        reduceOnly: true,
        triggerPx: trigger.triggerPx,
        orderType: trigger.tpsl === 'tp' ? 'Take Profit Market' : 'Stop Market',
      }));
      orders = [...orders, ...exits];
      return json(route, { status: 'ok', response: { type: 'order', data: { statuses: ['waitingForTrigger'] } } });
    }
    if (action.orders[0].r && action.orders[0].s === position) {
      position = null;
      orders = orders.filter((o) => !o.isTrigger);
    }
    return json(route, {
      status: 'ok',
      response: {
        type: 'order',
        data: { statuses: [{ filled: { totalSz: action.orders[0].s, avgPx: '2000', oid: 1 } }] },
      },
    });
  });
  await page.route('https://api.hyperliquid.xyz/info', (route) => {
    const { type, dex, user } = route.request().postDataJSON();
    if (type === 'extraAgents') return json(route, agent ? [{ address: agent, name: 'Vess' }] : []);
    if (type === 'frontendOpenOrders') return json(route, dex ? [] : orders);
    if (type === 'maxBuilderFee') return json(route, builderFee);
    if (type !== 'clearinghouseState' || user !== address) return route.fallback();
    return json(route, {
      time: Date.now(),
      marginSummary: { accountValue: '100' },
      withdrawable: '100',
      assetPositions:
        dex || !position
          ? []
          : [
              {
                type: 'oneWay',
                position: {
                  coin: 'ETH',
                  szi: position,
                  entryPx: '1990',
                  unrealizedPnl: '0.2',
                  returnOnEquity: '0.1',
                  liquidationPx: '1500',
                  marginUsed: '2',
                  leverage: { type: 'cross', value: 20 },
                },
              },
            ],
    });
  });
  const asked = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('asked') || '[]'));
  await page.goto('/#perps');
  await connect(page);
  await page.getByRole('button', { name: 'Enable trading' }).click();
  await expect(page.locator('#ppGo')).toHaveText('Buy / Long ETH');
  expect((await asked()).filter((t) => /ApproveAgent/.test(t))).toHaveLength(1);
  const signatures = (await asked()).length;

  await page.locator('#ppUnit').getByRole('button', { name: 'USD' }).click();
  await page.locator('#ppSz').fill('50');
  await page.locator('#ppGo').click();
  await expect.poll(() => sent.filter((a) => a.type === 'order').length).toBe(1);
  expect(sent.at(-1).orders[0]).toMatchObject({ a: 0, b: true, r: false, s: '0.025' });
  // In the asset itself, the order is exactly what was typed.
  await page.locator('#ppUnit').getByRole('button', { name: 'ETH' }).click();
  await page.locator('#ppSz').fill('0.013');
  await page.locator('#ppGo').click();
  await expect.poll(() => sent.filter((a) => a.type === 'order').length).toBe(2);
  expect(sent.at(-1).orders[0]).toMatchObject({ a: 0, b: true, r: false, s: '0.013' });
  // More than the account can carry: the button adds the money instead of going dead.
  await page.locator('#ppSz').fill('500');
  await expect(page.locator('#ppFine')).toContainText('in your Hyperliquid account. You have $');
  await expect(page.locator('#ppGo')).toHaveText('Add USDC');
  await page.locator('#ppGo').click();
  await expect(page.locator('#fundTitle')).toHaveText('Add USDC to Hyperliquid');
  await page.locator('#fundClose').click();

  // The price now is at the top of the page. A position's name brings its market there.
  await expect(page.locator('#ppHead th')).toHaveText([
    'Market',
    'Size',
    'Entry',
    'Liq. price',
    'Margin',
    'Profit',
    '',
  ]);
  await page.locator('#ppVenueBtn').click();
  await page.locator('#ppVenuePop').getByRole('button', { name: /GMX/ }).click();
  await expect(page.locator('#ppVenueBtn')).toContainText('GMX');
  // GMX takes any leverage, so here it can be typed. The slider still goes by whole numbers.
  const lever = page.getByLabel('Leverage, typed');
  await expect(page.locator('#ppLevN')).toBeHidden();
  await expect(page.locator('#ppLev')).toHaveAttribute('step', '1');
  await lever.fill('900');
  await expect(page.locator('#ppLevNote')).toContainText('× is the most here');
  await lever.press('Enter');
  await expect(page.locator('#ppLevNote')).toHaveText('');
  // A click anywhere on the box leaves a blinking cursor behind the number, not a selection without one.
  await lever.fill('12');
  await lever.press('Enter');
  await page.locator('.dial:has(#ppLev) .typed').click({ position: { x: 4, y: 20 } });
  await expect(lever).toBeFocused();
  expect(await lever.evaluate((e) => [e.selectionStart, e.selectionEnd, e.value])).toEqual([2, 2, '12']);
  // With real keys, like a person would.
  await lever.press('Backspace');
  await lever.press('Backspace');
  await lever.pressSequentially('2.5');
  await lever.press('Enter');
  await expect(lever).toHaveValue('2.5');
  await page.locator('#ppRows .t-see').first().click();
  await expect(page.locator('#ppVenueBtn')).toContainText('Hyperliquid');

  // Take profit, stop loss and closing a part sit in the position's own row, and typing survives the price ticking.
  await page.locator('#ppRows [data-ed]').click();
  const edit = page.locator('#ppRows .manage');
  await edit.locator('#ppTp').fill('1500');
  await expect(edit).toContainText('has to be above');
  await expect(edit.locator('.go')).toBeDisabled();
  await edit.locator('#ppTp').fill('2400');
  await edit.locator('#ppSl').fill('1800');
  await expect(edit).toContainText('You make about $8.20');
  await edit.locator('.go').click();
  await expect.poll(() => sent.at(-1).grouping).toBe('positionTpsl');
  expect(sent.at(-1).orders.map((o) => [o.b, o.r, o.s, o.p, o.t.trigger])).toEqual([
    [false, true, '0.02', '2160', { isMarket: true, triggerPx: '2400', tpsl: 'tp' }],
    [false, true, '0.02', '1620', { isMarket: true, triggerPx: '1800', tpsl: 'sl' }],
  ]);
  await expect(page.locator('#ppRows tr').first()).toContainText('Stop at $1,800');
  await edit.locator('#ppTp').fill('');
  await edit.locator('.go').click();
  // The new stop goes in first, then both old orders leave.
  await expect.poll(() => sent.at(-1).cancels?.length).toBe(2);
  expect(sent.at(-2).orders).toHaveLength(1);
  await edit.getByRole('button', { name: 'Close a part' }).click();
  await edit.locator('input[type=range]').fill('50');
  await edit.locator('.go').click();
  await expect.poll(() => sent.at(-1).orders?.[0]).toMatchObject({ b: false, r: true, s: '0.01' });
  const placed = () => sent.filter((a) => a.type === 'order').length;
  const before = placed();

  await page.reload();
  await expect(page.locator('#connect')).toHaveAttribute('title', address);
  await expect(page.locator('#ppGo')).toHaveText('Buy / Long ETH');
  await page.locator('#ppRows [data-cp]').click();
  await expect.poll(placed).toBe(before + 1);
  expect(sent.at(-1).orders[0]).toMatchObject({ b: false, r: true, s: '0.02' });
  // The result shows without a spinner, then leaves.
  await expect(page.locator('#step')).toContainText('Closed');
  await expect(page.locator('#step .spin')).toHaveCount(0);
  await expect(page.locator('#ppRows tr')).toHaveCount(0);
  await expect(page.locator('#step')).not.toHaveClass(/show/, { timeout: 6000 });
  await page
    .locator('#ppTabs')
    .getByRole('button', { name: /Open orders/ })
    .click();
  await page.locator('#ppRows [data-co]').click();
  await expect.poll(() => sent.at(-1)).toMatchObject({ type: 'cancel', cancels: [{ a: 0, o: 77 }] });
  expect(await asked()).toHaveLength(signatures);
  await page.locator('.side-nav [href="#home"]').click();
  await expect(page.locator('#activity .did')).toContainText([
    'Cancelled an order on ETH',
    'Closed the ETH long',
    'Closed part of the ETH long',
  ]);

  // The stored copy is encrypted, and disconnecting removes it.
  const stored = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const open = indexedDB.open('vess-keys', 1);
          open.onsuccess = () => {
            const all = open.result.transaction('keys').objectStore('keys').getAll();
            all.onsuccess = () => {
              open.result.close();
              resolve(all.result.map((x) => ({ exportable: x.secret.extractable, keys: Object.keys(x).sort() })));
            };
          };
        }),
    );
  expect(await stored()).toEqual([{ exportable: false, keys: ['address', 'box', 'exp', 'iv', 'secret'] }]);
  await page.locator('#disconnect').click();
  await expect.poll(stored).toEqual([]);
});

test('One Derive approval lasts across reloads: buy an option and sell it back without the wallet', async ({
  page,
}) => {
  const contract = market.derive.find((r) => r.t === 'C');
  const id = 'ETH-20270226-2200-C';
  const row = {
    ...contract,
    id,
    k: 2200,
    bid: 95,
    ask: 100,
    bidSz: 50,
    askSz: 50,
    mark: 97,
    iv: 0.6,
    delta: 0.4,
    idx: 2000,
    x: { ...contract.x, step: 0.01, min: 0.1, takerFee: 0.0003, baseFee: 0.5 },
  };
  await injectWallets(page);
  await page.addInitScript(() => {
    window.borrowRpc = (method) => {
      if (method === 'wallet_switchEthereumChain') return null;
      if (!/sign/i.test(method)) return;
      sessionStorage.setItem('signed', +(sessionStorage.getItem('signed') || 0) + 1);
      return '0x' + '11'.repeat(32) + '22'.repeat(32) + '1b';
    };
  });
  await page.route(/api\/options\?u=ETH/, (route) =>
    route.fulfill({ json: { at: Date.now(), errors: {}, u: 'ETH', rows: [row] } }),
  );
  let held = 0,
    key;
  const orders = [];
  const reply = (method, params) => {
    if (/get_subaccounts$/.test(method)) return { subaccount_ids: [7] };
    if (method === 'public/get_risk_universes')
      return [{ risk_universe_id: 1, managers: [{ manager_id: row.x.mgr, margin_type: 'SM' }] }];
    if (method === 'public/margin_watch')
      return {
        subaccount_id: 7,
        margin_type: 'SM',
        risk_universe_id: 1,
        initial_margin: '1000',
        collaterals: [{ asset_name: 'USDC', amount: '1000' }],
        positions: held
          ? [
              {
                instrument_type: 'option',
                instrument_name: id,
                amount: String(held),
                average_price: '100',
                mark_price: '97',
              },
            ]
          : [],
      };
    if (method === 'private/get_subaccount') return { manager_id: row.x.mgr };
    if (method === 'public/get_ticker') return { b: '95', a: '100', B: '50', A: '50', M: '97' };
    if (method === 'private/set_session_key') return (key = params.public_session_key) && {};
    if (method === 'private/order') {
      orders.push(params);
      held += (params.direction === 'buy' ? 1 : -1) * +params.amount;
      return { order: { order_status: 'filled' }, trades: [{ trade_amount: params.amount }] };
    }
    return {};
  };
  await page.route(/\/api\/derive\//, (route) => {
    const method = new URL(route.request().url()).pathname.split('/api/derive/')[1];
    return route.fulfill({ json: { result: reply(method, route.request().postDataJSON()) } });
  });
  await page.routeWebSocket('wss://api.derive.xyz/v3/ws', (ws) =>
    ws.onMessage((text) => {
      const { id, method, params } = JSON.parse(text);
      ws.send(JSON.stringify({ id, result: reply(method, params) }));
    }),
  );
  const o = page.locator('#optionsPage');
  await page.goto('/#options');
  await connect(page);
  await page.locator('#optAmt').fill('100');
  await o.getByRole('button', { name: 'Set up Derive' }).click();
  await expect(o.locator('.foot button').first()).toHaveText(/^Pay/);
  const signed = await page.evaluate(() => sessionStorage.getItem('signed'));
  await o.locator('#optGo').click();
  await expect.poll(() => orders.length).toBe(1);
  expect(orders[0]).toMatchObject({ direction: 'buy', signer: key, reduce_only: false, subaccount_id: 7 });

  await page.reload();
  await o.getByRole('button', { name: 'Manage' }).click();
  await o.getByRole('button', { name: 'Sell back' }).click();
  await expect.poll(() => orders.length).toBe(2);
  expect(orders[1]).toMatchObject({ direction: 'sell', signer: key, reduce_only: true, amount: orders[0].amount });
  await expect(o).toContainText('You have no open options on Derive');
  expect(await page.evaluate(() => sessionStorage.getItem('signed'))).toBe(signed);
});

test('Trades in one PT batch are priced as a running total', async () => {
  globalThis.window ??= globalThis;
  const { runningPrices } = await import('../src/terminal/ptPrices.js');
  // A market that pays 1% less for every 100 already sold into it.
  const asked = [];
  const ask = async (mk, from, to, amount, me, room) => {
    asked.push([from, amount, room]);
    return { out: (amount * (20000n - amount)) / 20000n };
  };
  const mk = { asset: { address: 'usdc' }, collateral: { address: 'pt' }, key: 'm' };
  const price = runningPrices({ ask, keyOf: (m) => m.key, me: 'me', slip: 0.005 });
  await price(mk, 'buy', 200n);
  expect(asked).toEqual([['usdc', 200n, 0.005]]);
  await price(mk, 'buy', 200n);
  // 198 on its own, 194 after the first one: 2% less, plus the usual room.
  expect(asked.at(-1)[1]).toBe(200n);
  expect(asked.at(-1)[2]).toBeCloseTo(1 - (194 / 198) * 0.995 + 0.001, 4);
  await expect(price(mk, 'buy', 4000n)).rejects.toThrow('too small');
  // Selling keeps its own total.
  await price(mk, 'sell', 200n);
  expect(asked.at(-1)).toEqual(['pt', 200n, 0.005]);
});

test('The options chart shows prices, volatility, payoff and open interest', async ({ page }) => {
  const now = Date.now();
  const contract = market.derive.find((r) => r.t === 'C');
  const exp = Math.floor(now / 1000) + 30 * 86400;
  const rows = [1800, 1900, 2000, 2100, 2200, 2300].flatMap((k) =>
    ['C', 'P'].map((t) => ({
      ...contract,
      id: `ETH-20270226-${k}-${t}`,
      k,
      t,
      exp,
      bid: 95,
      ask: 100,
      askSz: 50,
      bidSz: 50,
      mark: 97,
      iv: 0.5 + Math.abs(k - 2000) / 4000,
      delta: 0.4,
      theta: -2,
      oi: t === 'C' ? 10 : 5,
      idx: 2000,
      x: { ...contract.x, step: 0.01, min: 0.1, takerFee: 0.0003, baseFee: 0.5 },
    })),
  );
  await page.route(/api\/options(\?|$)/, (route) =>
    route.fulfill({ json: { at: now, errors: {}, u: 'ETH', rows, underlyings: [{ u: 'ETH', idx: 2000 }] } }),
  );
  const headers = { 'access-control-allow-origin': '*' };
  await page.route('https://api.hyperliquid.xyz/info', (route) => {
    const { type, req } = route.request().postDataJSON();
    if (type !== 'candleSnapshot') return route.fallback();
    const ms = { '1h': 36e5, '4h': 144e5, '1d': 864e5, '8h': 288e5 }[req.interval];
    const json = Array.from({ length: 200 }, (_, i) => ({
      t: Math.floor(now / ms) * ms - (199 - i) * ms,
      o: '2000',
      h: '2100',
      l: '1900',
      c: String(2000 + (i % 2) * 40),
      v: '5',
    }));
    return route.fulfill({ json, headers });
  });
  const iv = Array.from({ length: 100 }, (_, i) => [now - (100 - i) * 432e5, 50, 50, 50, 40 + i / 10]);
  await page.route('https://www.deribit.com/**', (route) =>
    route.fulfill({ json: { result: { data: iv } }, headers }),
  );
  await page.goto('/#options');
  const chart = page.locator('.graphs');
  // A price for the last day can be dragged on the chart or moved with the keyboard.
  const aim = chart.getByRole('slider');
  await expect(aim).toBeVisible();
  const before = +(await aim.getAttribute('aria-valuenow'));
  await aim.press('ArrowUp');
  await expect.poll(async () => +(await aim.getAttribute('aria-valuenow'))).toBeGreaterThan(before);
  // What if: the price can be typed, and an earlier day chosen. Until the last day the option is worth more.
  const half = page.locator('.pair > *').filter({ has: page.getByLabel('Example price for ETH') }),
    what = half.locator('.caption'),
    result = half.locator('.result');
  await page.locator('#optAmt').fill('100');
  await half.locator('.typed-in').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('2600');
  await expect(what).toContainText('If ETH is $');
  await expect(aim).toHaveAttribute('aria-valuenow', '2600');
  const atEnd = async () => +(await result.textContent()).replace(/[^\d.]/g, '');
  await expect.poll(atEnd).toBeGreaterThan(100);
  const end = await atEnd();
  await expect(half.locator('.under')).toContainText(/^\+\$[\d,]+ profit, [\d.]+× what you paid$/);
  await expect(aim).toContainText('+$');
  for (let i = 0; i < 12; i++) await aim.press('ArrowLeft');
  await expect(what).toContainText('and you sell on');
  await expect(half.locator('.under')).toContainText('About +$');
  await expect.poll(atEnd).toBeGreaterThan(end);
  await aim.press('ArrowRight');
  // It moves by hand as well, up and down and sideways, and by a click on the days ahead.
  await aim.hover();
  const spot = await aim.boundingBox();
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await page.mouse.down();
  await page.mouse.move(spot.x + spot.width / 2 - 40, spot.y + 90, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => +(await aim.getAttribute('aria-valuenow'))).toBeLessThan(2600);
  const dragged = await aim.getAttribute('aria-valuetext');
  const view = await chart.locator('.candles').boundingBox();
  await page.mouse.click(spot.x + spot.width / 2 - 20, view.y + 60);
  await expect(aim).not.toHaveAttribute('aria-valuetext', dragged);
  // Nothing below zero, typed or pasted.
  await page.locator('#optAmt').fill('');
  await page.locator('#optAmt').pressSequentially('-60e');
  await expect(page.locator('#optAmt')).toHaveValue('60');
  await chart.getByRole('button', { name: 'Volatility' }).click();
  await expect(chart).toContainText(/priced for 5\d% a year/);
  await expect(chart).toContainText('Volatility was lower on 100% of days in the past year.');
  await chart.getByRole('button', { name: 'By strike' }).click();
  await expect(chart).toContainText('Now $2,000');
  await chart.getByRole('button', { name: 'Payoff' }).click();
  await expect(chart).toContainText('Example $');
  await chart.locator('.plot-box').press('ArrowRight');
  await expect(chart.locator('.tip')).toContainText('Today');
  await chart.getByRole('button', { name: 'Open interest' }).click();
  await expect(chart).toContainText('60 ETH in calls');
  await page.goto('/#options/ladder');
  await expect(page.locator('#chainPage .graphs')).toBeVisible();
});

test('Covered calls show the newest price when the Rysk list is an old snapshot', async ({ page }) => {
  let asked = 0;
  await page.route('**/api/options/rysk', (route) => {
    const old = asked++ === 0;
    return route.fulfill({
      json: {
        rows: market.rysk.map((r) => ({ ...r, spot: old ? r.spot * 0.9 : r.spot })),
        at: Date.now() - (old ? 36e5 : 0),
      },
    });
  });
  await page.goto('/#options/calls');
  await expect.poll(() => asked, { timeout: 8000 }).toBeGreaterThan(1);
  const { spot, underlying } = market.rysk.find((r) => r.type === 'call');
  await expect(page.locator('#optionsPage')).toContainText(underlying + ' is at $' + spot.toFixed(2));
});

test('The full options chain opens with an order ready and goes back to where it was opened', async ({ page }) => {
  await page.goto('/#options/down');
  await page.getByRole('link', { name: 'All options' }).click();
  const chain = page.locator('#chainPage'),
    order = page.locator('#opTicket');
  await expect(chain).toBeVisible();
  // Its picked price is marked in the table and stays readable under the cursor.
  await expect(order).toContainText(/ETH \$[\d,]+ call/);
  await expect(chain.locator('button.buy')).toHaveCount(1);
  const picked = chain.locator('button.buy'),
    color = () => picked.evaluate((e) => getComputedStyle(e).backgroundColor);
  const before = await color();
  await picked.hover();
  expect(await color()).toBe(before);
  await expect(page.getByText('Pick a price in the table')).toHaveCount(0);
  await expect(chain.getByRole('link', { name: 'Covered calls' })).toHaveCount(0);
  await chain.getByRole('link', { name: 'Back to options' }).click();
  await expect(page).toHaveURL(/#options\/down$/);
  await page.goto('/#options/ladder');
  await page.reload();
  await page.getByRole('link', { name: 'Back to options' }).click();
  await expect(page).toHaveURL(/#options$/);
});

test('Multiply always opens something new, and an open position is changed in its own row', async ({ page }) => {
  await injectWallets(page);
  const usdc = { ...token(1), address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', usd: 1 },
    weth = { symbol: 'WETH', decimals: 18, address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', usd: 2000 };
  const at = (market, apy, n) => ({
    protocol: 'Morpho',
    chainId: 1,
    chain: 'Ethereum',
    market,
    apy,
    ltv: 0.86,
    lt: 0.86,
    colApy: 0,
    liquidityUsd: 9e6,
    asset: usdc,
    collateral: weth,
    tx: {
      kind: 'morpho',
      morpho: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
      marketParams: {
        loanToken: usdc.address,
        collateralToken: weth.address,
        oracle: '0x' + n.repeat(20),
        irm: '0x' + '66'.repeat(20),
        lltv: '860000000000000000',
      },
    },
  });
  // The position is in the cheaper market, the one that would be suggested otherwise.
  const rates = [at('mine', 0.03, '55'), at('other', 0.05, '77')];
  await page.route('**/api/rates', (route) =>
    route.fulfill({ json: { ...market.rates, ethUsd: 2000, rates, loans: rates } }),
  );
  await page.goto('/#leverage');
  await expect(page.locator('#levRoute .line.best')).toContainText('3.00%');
  const params = rates[0].tx.marketParams;
  const key = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ['address', 'address', 'address', 'address', 'uint256'],
      Object.values(params),
    ),
  ).slice(2);
  await page.evaluate(
    ({ position, state, key }) => {
      window.borrowRpc = (method, [call] = []) => {
        if (method !== 'eth_call') return;
        if (call.data.startsWith(position.sig))
          return call.data.includes(key) ? position.data : '0x' + '0'.repeat(192);
        if (call.data.startsWith(state.sig)) return state.data;
      };
    },
    {
      key,
      // 1 ETH locked, 1,000 USDC owed: twice the money
      position: {
        sig: selector('position(bytes32,address)'),
        data: '0x' + word(0) + word(1000000000000000n) + word(10n ** 18n),
      },
      state: {
        sig: selector('market(bytes32)'),
        data: '0x' + word(0) + word(0) + word(1000000000000n) + word(1000000000000000000n) + word(0) + word(0),
      },
    },
  );
  await connect(page);
  const mine = page.locator('#multiplied');
  const row = mine.locator('button.line');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('$1,000');
  await expect(row).toContainText('2×');
  // The top is still about a new position, in the other market.
  await expect(page.locator('#levPage')).toContainText('You deposit');
  await expect(page.locator('#levRoute .line.best')).toContainText('5.00%');
  await expect(page.locator('#levRoute')).toContainText('already open');

  await row.click();
  const manage = mine.locator('.manage');
  await expect(manage.locator('.go')).toBeDisabled();
  await manage.locator('input[type=range]').fill('3');
  await expect(manage.locator('.go')).toHaveText('Change to 3×');
  await expect(manage).toContainText('$1,000 to $2,0');
  // Moving this slider leaves the one on top alone.
  await expect(page.locator('#levL')).toHaveValue('2');
  // The slider goes from one whole number to the next, and the box under it takes what lies in between.
  const typed = page.locator('.dial:has(#levL) .typed input');
  await expect(page.locator('.dial:has(#levL)')).toContainText(/Max \d+×/);
  await page.locator('#levL').press('ArrowRight');
  await expect(typed).toHaveValue('3');
  await typed.click();
  await typed.press('Backspace');
  await typed.pressSequentially('2.35');
  await typed.press('Enter');
  await expect(typed).toHaveValue('2.35');
  await expect(page.locator('#levL')).toHaveValue('2');
  await manage.getByRole('button', { name: 'Close' }).first().click();
  await expect(manage).toContainText('Pays back $1,000');
  await expect(manage.locator('.go')).toBeEnabled();
});

test('Chart prices can be dragged and scaled by hand, and fit again with one click', async ({ page }) => {
  const now = Date.now();
  await page.route('https://api.hyperliquid.xyz/info', (route) => {
    const { type, req } = route.request().postDataJSON();
    if (type !== 'candleSnapshot') return route.fallback();
    const json = Array.from({ length: 300 }, (_, i) => ({
      t: Math.floor(now / 9e5) * 9e5 - (299 - i) * 9e5,
      o: '2000',
      h: '2030',
      l: '1970',
      c: String(2000 + (i % 2) * 20),
      v: '5',
      s: 'ETH',
      i: req.interval,
    }));
    return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('/#perps');
  const chart = page.locator('#ppTv'),
    auto = chart.locator('.chart-auto');
  await expect(page.locator('#ppOhlc')).toContainText('2,0');
  await expect(auto).toBeHidden();
  const box = await chart.boundingBox();
  // Up and down on the chart itself.
  await page.mouse.move(box.x + 200, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 180, { steps: 4 });
  await page.mouse.up();
  await expect(auto).toBeVisible();
  await auto.click();
  await expect(auto).toBeHidden();
  // The price axis, by dragging and with the wheel.
  await page.mouse.move(box.x + box.width - 25, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 25, box.y + 220, { steps: 4 });
  await page.mouse.up();
  await expect(auto).toBeVisible();
  await page.mouse.dblclick(box.x + box.width - 25, box.y + 120);
  await expect(auto).toBeHidden();
  await page.mouse.wheel(0, 200);
  await expect(auto).toBeVisible();
  // Another candle size starts fitted.
  await page.locator('#ppTf').getByRole('button', { name: '4h', exact: true }).click();
  await expect(auto).toBeHidden();
  // An example size leaves the candles alone and names the liquidation price at the edge.
  const away = chart.locator('.chart-away');
  await expect(away).toHaveText('↓ Liquidation $1,640, 18% lower');
  // A size or leverage of your own brings the line into view.
  await page.locator('#ppQuick').getByRole('button', { name: '$1,000', exact: true }).click();
  await expect(away).toBeHidden();
  await expect(auto).toBeHidden();
  // So far off that the candles would go flat: one click shows it, another goes back.
  await page.locator('#ppLev').fill('2');
  await expect(away).toContainText('48% lower');
  await away.click();
  await expect(away).toBeHidden();
  await expect(auto).toBeVisible();
  await auto.click();
  await expect(away).toBeVisible();
  // The other colours make a new chart. Nothing of the old one stays behind.
  await page.locator('.side .theme').last().click();
  await expect(away).toHaveCount(1);
  await expect(auto).toHaveCount(1);
  await expect(away).toContainText('48% lower');
  await expect(page.locator('html')).not.toHaveClass(/turning/);
  await chart.scrollIntoViewIfNeeded();
  const at = await chart.boundingBox();
  await page.mouse.move(at.x + 200, at.y + 120);
  await page.mouse.down();
  await page.mouse.move(at.x + 200, at.y + 180, { steps: 4 });
  await page.mouse.up();
  await expect(auto).toBeVisible();
});

test('Fixed yield: a PT is priced to its date, bought with any dollar, and an unknown market is refused', async ({
  page,
}) => {
  const ends = new Date(Date.now() + 100 * 864e5).toISOString();
  const pt = (n, name, apy, more = {}) => ({
    side: 'fixed-pt',
    chainId: 1,
    chain: 'Ethereum',
    name,
    pendleMarket: '0x' + n.repeat(20),
    expiry: ends,
    expired: false,
    apy,
    unit: 'USD',
    liquidityUsd: 5e6,
    pt: { symbol: `PT-${name}-4APR2027`, address: '0x' + n.repeat(20), decimals: 18, usd: 0.98 },
    inputs: [
      { symbol: 'USDC', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6, usd: 1 },
      { symbol: 'USDT', address: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6, usd: 1 },
    ],
    ...more,
  });
  await page.route('**/api/rates', (route) =>
    route.fulfill({
      json: {
        ...market.rates,
        pts: [pt('a1', 'thin', 0.3, { liquidityUsd: 2e4 }), pt('b2', 'siUSD', 0.08), pt('c3', 'reUSD', 0.06)],
      },
    }),
  );
  await page.route('https://api.routescan.io/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        items: [
          {
            chainId: '1',
            tokenAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
            tokenSymbol: 'USDC',
            tokenDecimals: 6,
            tokenQuantity: '5000000000',
            tokenPrice: '1',
          },
        ],
      },
    }),
  );
  await injectWallets(page);
  await page.addInitScript(() => {
    window.borrowRpc = (method, [call] = []) => {
      if (method === 'wallet_switchEthereumChain') return null;
      if (/send|sign/i.test(method)) window.asked = method;
      // Plenty of USDC. The market contract answers nothing Pendle would.
      if (method !== 'eth_call') return;
      const balance = call.data.startsWith('0x70a08231');
      return '0x' + (balance ? (10n ** 10n).toString(16) : '').padStart(balance ? 64 : 640, '0');
    };
  });
  await page.goto('/#lend');
  await connect(page);
  await expect(page.locator('#lendPage')).toContainText('You have 5,000 USDC');
  await page.locator('#lendAmt').fill('1000');
  const route = page.locator('#lendRoute');
  await page.locator('#lendPage .terms button').nth(2).click();
  await expect(route.locator('.line.best')).toContainText('PT-siUSD');
  await expect(route).not.toContainText('PT-thin');
  await expect(page.locator('#lendPage')).toContainText(/\$2\d.*by /);
  await route.getByRole('button', { name: /Choose PT-reUSD/ }).click();
  await expect(route.locator('.line.best')).toContainText('6.00%');
  await page.evaluate(() => {
    window.said = [];
    const step = document.getElementById('step');
    new MutationObserver(() => window.said.push(step.textContent)).observe(step, {
      childList: true,
      subtree: true,
    });
  });
  await expect(page.locator('#lendGo')).toHaveText('Deposit 1,000 USDC');
  await page.locator('#lendGo').click();
  await expect.poll(() => page.evaluate(() => window.said.join())).toContain('could not be verified');
  expect(await page.evaluate(() => window.asked)).toBeUndefined();
  await page.locator('#lendPage .terms button').first().click();
  await expect(page.locator('#lendPage')).toContainText('a year');
});

test('A loan moves in steps that both lenders accept, and ends with the same debt', async () => {
  const from = { ltv: 0.8, col: 2000, debt: 1 },
    to = { ltv: 0.86, col: 2000, debt: 1 };
  const plan = await planMove({ col: 1, debt: 1000, from, to, sameCol: true, sameDebt: true });
  let col = 1,
    debt = 1000,
    there = 0,
    owed = 0;
  for (const x of plan.steps) {
    col -= x.withdraw;
    expect(debt).toBeLessThanOrEqual(col * 2000 * 0.8 + 1e-6); // the old lender lets go of it
    there += x.supply;
    owed += x.borrow || 0;
    expect(owed).toBeLessThanOrEqual(there * 2000 * 0.86); // the new one lends that much
    debt = x.done ? 0 : debt - (x.repay || 0);
  }
  expect([col, debt, +there.toFixed(9)]).toEqual([0, 0, 1]);
  expect(owed).toBeLessThan(1002);

  // Other collateral and another token, bought along the way.
  const swapped = await planMove(
    { col: 1, debt: 1000, from, to: { ltv: 0.7, col: 50000, debt: 1.1 }, sameCol: false, sameDebt: false },
    async (side, x) => ({ out: (side === 'col' ? (x * 2000) / 50000 : x * 1.1) * 0.996 }),
  );
  expect(swapped.col).toBeCloseTo(0.04, 3);
  expect(swapped.debt * 1.1).toBeGreaterThan(1000);
  expect(swapped.debt * 1.1).toBeLessThan(1007); // what the swaps cost

  // In one account only the token owed changes. The collateral stays where it is.
  const account = { ltv: 0.8, col: 2000, debt: 1 };
  const switched = await planMove(
    { col: 1, debt: 1000, from: account, to: account, sameCol: true, sameDebt: false, sameAccount: true },
    async (_, x) => ({ out: x * 0.999 }),
  );
  expect(switched.steps.every((x) => !x.withdraw)).toBe(true);
  expect(switched.steps.at(-1).done).toBe(true);
  await expect(planMove({ col: 1, debt: 1590, from, to, sameCol: true, sameDebt: true })).rejects.toThrow(
    'too close',
  );
});

test('A loop of two assets with the same price is planned in the loan token', async () => {
  // 10 wstETH worth 12.5 ETH, borrowing ETH up to 4x.
  const P = 1.25,
    swap = async (side, x) => (side === 'buy' ? x / P : x * P) * 0.999;
  const up = await planLegs({ col: 10, debt: 0, P, ltv: 0.93, target: targetDebt(10, 0, P, 4), dust: 1e-5 }, swap);
  expect(up.debt).toBeCloseTo(37.5, 2);
  const down = await planLegs({ ...up, P, ltv: 0.93, target: 0, close: true, dust: 1e-5, slip: 0.003 }, swap);
  expect(down.legs.at(-1).repay).toBe('all');
  expect(down.col).toBeCloseTo(10, 0);
});

test('A limit order signs exactly what is on screen, and a changed one is refused', async ({ page }) => {
  await injectWallets(page);
  const book = '0xcab2FA2eeab7065B45CBcF6E3936dDE2506b4f6C',
    sent = [];
  const weth = (id) => ({ ...token(id), symbol: 'WETH', name: 'Wrapped Ether', decimals: 18, priceUSD: '2000' });
  await page.route('https://li.quest/v1/tokens**', (route) => {
    const id = Number(new URL(route.request().url()).searchParams.get('chains'));
    const list = [token(id), eth(id), { ...weth(id), address: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1' }];
    return route.fulfill({ json: { tokens: { [id]: list } } });
  });
  let orders = [],
    twist = {};
  await page.route('https://limit-order.kyberswap.com/**', (route) => {
    const url = new URL(route.request().url()),
      body = route.request().postDataJSON();
    const ok = (data) =>
      route.fulfill({ json: { code: 0, data }, headers: { 'access-control-allow-origin': '*' } });
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      });
    if (url.pathname.endsWith('active-making-amount')) return ok({ activeMakingAmount: '5000000' });
    if (url.pathname.endsWith('/orders') && !body)
      return ok({ orders: url.searchParams.get('chainId') === '42161' ? orders : [] });
    const names =
      'salt:uint256 makerAsset:address takerAsset:address maker:address receiver:address allowedSender:address makingAmount:uint256 takingAmount:uint256 feeConfig:uint256 makerAssetData:bytes takerAssetData:bytes getMakerAmount:bytes getTakerAmount:bytes predicate:bytes interaction:bytes';
    const list = (text) => text.split(' ').map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] }));
    if (url.pathname.endsWith('orders/sign-message')) {
      const amounts = AbiCoder.defaultAbiCoder()
        .encode(['uint256', 'uint256'], [body.makingAmount, body.takingAmount])
        .slice(2);
      const pays = '0x37334Cd06DFEcd2e9b3937a6dA17853d637A5b94';
      return ok({
        primaryType: 'Order',
        types: { Order: list(names) },
        domain: { name: 'Kyber DSLO Protocol', version: '1', chainId: 42161, verifyingContract: book },
        message: {
          ...body,
          salt: '7',
          receiver: pays,
          allowedSender: ZeroAddress,
          feeConfig: String((100n << 160n) + 5n),
          makerAssetData: '0x',
          takerAssetData: '0x',
          getMakerAmount: '0xf4a215c3' + amounts,
          getTakerAmount: '0x296637bf' + amounts,
          predicate: '0x12',
          interaction: pays + body.maker.slice(2),
          ...twist,
        },
      });
    }
    if (url.pathname.endsWith('cancel-sign'))
      return ok({
        primaryType: 'CancelOrder',
        types: { CancelOrder: list('chainId:string maker:address orderIds:uint64[]') },
        domain: { name: 'Kyber Limit Order Protocol', version: '1', chainId: '42161' },
        message: body,
      });
    sent.push([url.pathname.split('/').at(-1), body]);
    if (url.pathname.endsWith('/cancel')) orders = [];
    else
      orders = [
        {
          id: 9,
          chainId: '42161',
          makerAssetSymbol: 'USDC',
          takerAssetSymbol: 'WETH',
          makerAssetDecimals: 6,
          takerAssetDecimals: 18,
          makingAmount: body.makingAmount,
          takingAmount: body.takingAmount,
          filledMakingAmount: '250000000',
          status: 'partially_filled',
          nativeOutput: true,
          createdAt: 1,
          expiredAt: body.expiredAt,
        },
      ];
    return ok({ id: 9 });
  });
  const big = '0x' + (10n ** 12n).toString(16).padStart(64, '0');
  await page.addInitScript((big) => {
    window.signed = [];
    let chain = '0xa4b1';
    window.borrowRpc = (method, params) => {
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') return ((chain = params[0].chainId), null);
      if (method === 'eth_call') return big;
      if (method === 'eth_signTypedData_v4') return (window.signed.push(params[1]), '0x' + '11'.repeat(65));
    };
  }, big);
  await page.goto('/#swap');
  await expect(page.locator('#swRoute')).toContainText('Best route');
  await page.getByRole('button', { name: 'Limit order' }).click();
  await connect(page);
  const price = page.locator('#swLimit'),
    box = page.locator('#swLimitBox');
  await expect(box).toContainText('Buy when 1 ETH costs');
  await expect(page.locator('#swToTok')).toContainText('Arbitrum');
  await box.getByRole('button', { name: '−10%' }).click();
  await expect(price).toHaveValue('1800');
  await price.fill('1600');
  await expect(page.locator('#swOut')).toHaveText('0.6250');
  await expect(page.locator('#swOrders')).toContainText('20% better');
  // Someone else as the receiver, or a smaller amount, never reaches the wallet.
  for (const change of [{ receiver: '0x' + '99'.repeat(20) }, { takingAmount: '1' }, { interaction: '0x' }]) {
    twist = change;
    await page.locator('#swGo').click();
    await expect(page.locator('#step')).toContainText('No transaction sent');
    await expect(page.locator('#swGo')).toBeEnabled();
  }
  expect(await page.evaluate(() => window.signed.length)).toBe(0);
  twist = {};
  await page.locator('#swGo').click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0][1]).toMatchObject({
    chainId: '42161',
    makingAmount: '1000000000',
    takingAmount: '625000000000000000',
    nativeOutput: true,
    salt: '7',
  });
  const row = page.locator('.sw-orders li');
  await expect(row).toContainText('1,000 USDC to 0.625 ETH');
  await expect(row).toContainText('25% filled');
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => sent.at(-1)[0]).toBe('cancel');
  expect(sent.at(-1)[1].orderIds).toEqual([9]);
  await expect(row).toHaveCount(0);
});

test('Credit asks for the end date, says what is missing, and multiplies from any asset in the wallet', async ({
  page,
}) => {
  const day = (n) => Math.floor(Date.now() / 1000) + 86400 * n,
    weth = { symbol: 'WETH', address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', decimals: 18, lltv: 0.86 };
  const offer = (n, borrowRate, maturesAt) => ({
    ...market.rates.fixed[0],
    maturityId: '0x' + n.repeat(32),
    maturesAt,
    collaterals: [weth],
    borrowRate,
    borrowLiq: 5e6,
    lendRate: null,
    lendLiq: 0,
  });
  await page.route('**/api/rates', (route) =>
    route.fulfill({
      json: {
        ...market.rates,
        fixed: [offer('a1', 0.0405, day(35)), offer('b2', 0.0481, day(64)), offer('c3', 0.01, day(1))],
      },
    }),
  );
  await page.route('https://api.routescan.io/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        items: [
          {
            chainId: '42161',
            tokenAddress: zero,
            tokenDecimals: 18,
            tokenSymbol: 'ETH',
            tokenQuantity: '1500000000000000000',
            tokenPrice: '2000',
          },
        ],
      },
    }),
  );
  await injectWallets(page);
  await page.goto('/#borrow');
  await connect(page);
  const terms = page.locator('#borrow .terms button');
  // Any time and two dates. An offer that ends tomorrow is left out.
  await expect(terms).toHaveCount(3);
  // Always the day itself, also when a month has only one.
  for (const n of [1, 2]) await expect(terms.nth(n)).toContainText(/^\d+ [A-Z][a-z]{2}/);
  await terms.nth(1).click();
  await expect(page.locator('#borrowRoute .line.best')).toContainText('Morpho Midnight');
  await expect(page.locator('#borrowRoute .line.best')).toContainText('4.05%');
  await expect(page.locator('#borrow')).toContainText(/You pay back [\d,.]+ USDC by /);
  await expect(page.locator('#borrow .need')).toContainText(/You need [\d.]+ ETH on Ethereum/);
  await expect(page.locator('#borrow .need')).toContainText('1.5 ETH on Arbitrum');
  await expect(page.locator('#borrowGo')).toHaveText('Bridge ETH');
  await terms.first().click();
  await expect(page.locator('#borrow')).toContainText('APY, about');
  // The dialog opens on what the wallet has, with enough of it.
  await page.locator('#borrow .need-go').click();
  await expect(page.locator('#fundDialog')).toBeVisible();
  await expect(page.locator('#fundChain')).toHaveText('Arbitrum');
  await expect.poll(async () => +(await page.locator('#fundAmt').inputValue())).toBeGreaterThan(0);
  await page.locator('#fundClose').click();
  await page.locator('#creditNav [href="#pt"]').click();
  await expect(page.locator('#levDepAsset')).toContainText('ETH');
  // It opens on what the wallet holds, also when that is on another network.
  await expect(page.locator('#levDep')).toHaveValue('1.5');
  await expect(page.locator('#levPage .need')).toContainText('1.5 ETH on Arbitrum');
  await page.locator('#levPage').getByRole('button', { name: 'All assets' }).click();
  await expect(page.locator('#levRoute h2')).toHaveText('Everything you can multiply');
  // A market for another asset turns the deposit into the same worth of it.
  await markets(page, '#levRoute').filter({ hasText: 'PT-' }).first().click();
  await expect(page.locator('#ptPage .need')).toBeVisible();
  expect(+(await page.locator('#ptDep').inputValue())).toBeGreaterThan(1000);
});

test('What the wallet does not have comes first, on the page and in the window that brings money over', async ({
  page,
}) => {
  const tiny = 289_000_000_000_000n;
  await page.route('https://api.routescan.io/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        items: [
          {
            chainId: '42161',
            tokenAddress: zero,
            tokenDecimals: 18,
            tokenSymbol: 'ETH',
            tokenQuantity: String(tiny),
            tokenPrice: '2000',
          },
        ],
      },
    }),
  );
  // Every network answers for itself.
  for (const [host, id] of [
    ['https://forno.celo.org/**', '0xa4ec'],
    ['https://arb1.arbitrum.io/**', '0xa4b1'],
  ])
    await page.route(host, (route) => {
      const body = route.request().postDataJSON();
      const reply = (r) => ({
        id: r.id,
        jsonrpc: '2.0',
        result:
          r.method === 'eth_chainId'
            ? id
            : r.method === 'eth_getBalance' && id === '0xa4b1'
              ? '0x' + tiny.toString(16)
              : '0x' + '0'.repeat(64),
      });
      return route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: Array.isArray(body) ? body.map(reply) : reply(body),
      });
    });
  await injectWallets(page);
  await page.goto('/#borrow');
  await connect(page);
  const need = page.locator('#borrow .need');
  // Untouched, it starts from the little there is.
  await expect.poll(async () => +(await page.locator('#collateral').inputValue())).toBeLessThan(0.000289);
  await page.locator('#collateral').fill('1');
  // Too little is said, and there is still a way to bring more: never only a dead button.
  await expect(need).toContainText(/You need 1 ETH on \w+/);
  await expect(need).toContainText('You can pay with any token, from any network.');
  await expect(need).toContainText('This wallet holds about $0.58 in all.');
  await expect(need.getByRole('button', { name: /^Use / })).toHaveCount(0);
  await expect(page.locator('#borrowGo')).toHaveText('Bridge ETH');
  await expect(page.locator('#borrowGo')).toBeEnabled();
  for (const button of [need.locator('.need-go'), page.locator('#borrowGo')]) {
    await button.click();
    await expect(page.locator('#fundDialog')).toBeVisible();
    await expect(page.locator('#fundTitle')).toContainText('Get ETH on');
    await page.locator('#fundClose').click();
  }
  // The same on every other page that takes money from the wallet.
  for (const [view, amount, box, go, text] of [
    ['lend', '#lendAmt', '#lendPage .need', '#lendGo', /^Bridge /],
    ['leverage', '#levDep', '#levPage .need', '#levGo', /^Bridge /],
  ]) {
    await page.evaluate((v) => (location.hash = v), view);
    await expect.poll(async () => +(await page.locator(amount).inputValue())).toBeGreaterThan(0);
    await page.locator(amount).fill('50');
    await expect(page.locator(box)).toContainText('You need 50 ');
    await expect(page.locator(go)).toHaveText(text);
    await expect(page.locator(go)).toBeEnabled();
  }
});

test('Leverage is offered in whole numbers', () => {
  for (const ltv of [0.5, 0.7, 0.86, 0.945]) {
    const most = maxLeverage(ltv);
    if (most >= 2) expect(most % 1).toBe(0);
  }
  expect(wholeSteps(1.1, 4)).toEqual({ min: 2, max: 4 });
  expect(wholeSteps(1.1, 2)).toEqual({ min: 1, max: 2 });
  expect(wholeSteps(1.1, 1.8)).toEqual({ min: 1, max: 2 });
  expect(wholeSteps(1, 25)).toEqual({ min: 1, max: 25 });
});

test('No box for an amount takes a minus or a letter', async ({ page }) => {
  for (const [hash, box] of [
    ['yield', '#vaultAmt'],
    ['yield/explore', '#hedgeAmt'],
    ['lend', '#lendAmt'],
    ['borrow', '#collateral'],
    ['leverage', '#levDep'],
    ['perps', '#ppSz'],
    ['swap', '#swAmt'],
  ]) {
    await page.goto('/?' + hash + '#' + hash);
    const input = page.locator(box);
    await expect(input).toBeVisible();
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.pressSequentially('-1e2');
    await expect(input, hash).toHaveValue('12');
    // Pasted figures keep their meaning.
    for (const [pasted, kept] of [
      ['-60', '60'],
      ['$1,234.50', '1234.50'],
    ]) {
      await input.press('ControlOrMeta+a');
      await page.evaluate((text) => document.execCommand('insertText', false, text), pasted);
      await expect(input, hash).toHaveValue(kept);
    }
  }
});

test('Light mode is one click away, stays after a reload and redraws the charts', async ({ page }) => {
  await page.goto('/#perps');
  await expect(page.locator('#ppTv canvas').first()).toBeAttached();
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect.poll(ground).toBe('rgb(19, 25, 22)');
  await page.locator('.side .theme').click();
  // The new colours spread from the button that was pressed.
  const spreading = () =>
    page.evaluate(() =>
      document.getAnimations().some((a) => a.animationName === 'spread' && a.playState === 'running'),
    );
  await expect.poll(spreading, { intervals: [20] }).toBe(true);
  await expect.poll(ground).toBe('rgb(245, 247, 243)');
  await expect.poll(spreading).toBe(false);
  await expect(page.locator('html')).not.toHaveClass(/turning/);
  await expect(page.locator('#ppTv canvas').first()).toBeAttached();
  await page.reload();
  await expect.poll(ground).toBe('rgb(245, 247, 243)');
  await page.locator('.side .theme').click();
  await expect.poll(ground).toBe('rgb(19, 25, 22)');
});

test('A source that fails stays off Home, and the credit pages only mention it once its data is old', async ({
  page,
}) => {
  let extra = { errors: { 'Tenor fixed': 'down', Venus: 'down', Lista: 'down' } };
  await page.route('**/api/rates', (route) => route.fulfill({ json: { ...market.rates, ...extra } }));
  const line = page.locator('#sourceStatus');
  await page.goto('/#home');
  await expect(page.locator('#homeView')).toBeVisible();
  await page.goto('/#borrow');
  await expect(line).toHaveText(
    'Tenor, Venus, and Lista did not answer for a while. Those rates may be old or missing.',
  );
  await page.goto('/#leverage');
  await expect(line).toHaveText('Venus and Lista did not answer for a while. Those rates may be old or missing.');
  await page.goto('/#home');
  await expect(line).toBeHidden();
  // Right after a restart the saved rates are old, and new ones are on their way.
  extra = { errors: {}, stale: true, ageMs: 13 * 3600_000, pending: ['rates', 'fixed'] };
  await page.goto('/#borrow');
  await page.reload();
  await expect(page.locator('.markets button.line:visible').first()).toBeVisible();
  await expect(line).toBeHidden();
  extra = { errors: {}, stale: true, ageMs: 25 * 60_000 };
  await page.reload();
  await expect(line).toContainText('These rates are 25 min old');
});

test('What opens and moves does so smoothly, and not at all when less motion is asked for', async ({ page }) => {
  await page.goto('/#credit');
  const mark = page.locator('.side .mark');
  await expect(mark).not.toHaveClass(/flowing/);
  await page.locator('.side .logo').hover();
  await expect(mark).toHaveClass(/flowing/);
  const line = () => mark.locator('.flow path').first().getAttribute('d');
  const first = await line();
  await expect.poll(line).not.toBe(first);
  // Runs out to the artwork again.
  await page.mouse.move(900, 600);
  await expect(mark).not.toHaveClass(/flowing/, { timeout: 8000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.side .logo').hover();
  await page.waitForTimeout(100);
  await expect(mark).not.toHaveClass(/flowing/);
});

test('Every lender is listed when its contracts are known, and an unknown one is left out', async ({ page }) => {
  const usdc = { ...token(1), address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', usd: 1 },
    weth = { symbol: 'WETH', address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', decimals: 18, usd: 2000 };
  const row = (protocol, tx, apy, more) => ({
    protocol,
    chainId: 1,
    chain: 'Ethereum',
    market: protocol,
    apy,
    ltv: 0.8,
    lt: 0.85,
    colApy: 0,
    liquidityUsd: 1e7,
    asset: usdc,
    collateral: weth,
    tx,
    ...more,
  });
  const bsc = { chainId: 56, chain: 'BSC' };
  const loans = [
    row(
      'Aave v4',
      { kind: 'aave4', spoke: '0x435272ceff93a1e657e8abfdf0a13e95900a3a56', reserve: 1, back: 0 },
      0.01,
      {
        chainId: 43114,
        chain: 'Avalanche',
      },
    ),
    row('Curve', { kind: 'curve', vault: '0xa920de414ea4ab66b97da1bfe9e6eca7d4219635' }, 0.02),
    row(
      'Liquity',
      {
        kind: 'liquity',
        vault: '0x372abd1810eaf23cb9d941bbe7596dfb2c46bc65',
        manager: '0x7bcb64b2c9206a5b699ed43363f6f98d4776cf5a',
        rate: '19000000000000000',
      },
      0.019,
      { min: 2000 },
    ),
    row(
      'Venus',
      {
        kind: 'venus',
        pool: '0xfD36E2c2a6789Db23113685031d7F16329158384',
        vault: '0xfD5840Cd36d94D7229439859C0112a4185BC0255',
        back: '0xf508fCD89b8bd15579dc79A6827cB4686A3592c8',
      },
      0.03,
      bsc,
    ),
    row(
      'Euler',
      {
        kind: 'euler',
        vault: '0xe0a80d35bb6618cba260120b279d357978c42bce',
        back: '0xd8b27cf359b7d15710a5be299af6e7bf904984c2',
      },
      0.035,
    ),
    row('Unknown', { kind: 'curve', vault: '0x' + '9'.repeat(40) }, 0.001),
  ];
  await page.route('**/api/rates', (route) => route.fulfill({ json: { ...market.rates, loans } }));
  await page.goto('/#borrow');
  const list = page.locator('#borrowRoute');
  await expect(list.locator('button.line')).toHaveCount(5);
  for (const name of ['Aave v4', 'Curve', 'Liquity', 'Venus', 'Euler']) await expect(list).toContainText(name);
  await expect(list).not.toContainText('Unknown');
  // Liquity starts at 2,000.
  await page.locator('#amount').fill('100');
  await list.getByRole('button', { name: /Choose Liquity/ }).click();
  await expect(page.locator('#borrow')).toContainText('Liquity lends 2,000 USDC or more.');
  await expect(page.locator('#borrowGo')).toBeDisabled();
});

// ---- funding positions: Lockstep's open and close flows against a mocked keeper and venue ----
const KEEPER = 'lockstep-production-aafa.up.railway.app';
const tradingKey = '0x' + '12'.repeat(32);
async function yieldVenue(page, { auto = false, positions = [], keeper } = {}) {
  const feed = JSON.parse(readFileSync(new URL('./yield-market.json', import.meta.url)));
  const [market] = feed.opportunities;
  // the saved market always has two months left
  const day = new Date(expiry * 1000).toISOString().slice(0, 10);
  const settles = Date.parse(day + 'T08:00:00Z') / 1000;
  const rename = (name) => name.replace(/-\d{8}-/, '-' + day.replaceAll('-', '') + '-');
  market.maturity = market.chain.expiry = settles;
  market.slug = 'eth-derive-' + day;
  for (const q of market.chain.quotes)
    Object.assign(q, { callName: rename(q.callName), putName: rename(q.putName) });
  market.previews.optionsPerp.gate.open = true;
  // funding that has paid well throughout, so the entry gate is open
  market.funding.trailing = Object.fromEntries(Object.keys(market.funding.trailing).map((k) => [k, 0.2]));
  feed.fundingDaily.ETH = feed.fundingDaily.ETH.map((_, i, all) => ({
    t: Date.now() - (all.length - i) * 86400000,
    apr: 0.2,
  }));
  feed.updatedAt = Date.now();
  const calls = [];
  await page.route('https://' + KEEPER + '/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = req.postDataJSON?.() ?? null;
    if (req.method() === 'POST') calls.push([url.pathname, body]);
    const json =
      url.pathname === '/opportunities'
        ? { ...feed, updatedAt: Date.now() }
        : url.pathname === '/health'
          ? { ok: true, auto: true, protect: true }
          : url.pathname === '/keeper/ref'
            ? { limit: -20, samples: 30, share: 0.5, windowMinutes: 30, history: [] }
            : keeper?.(url.pathname, body, url);
    return json
      ? route.fulfill({ json, headers })
      : route.fulfill({ status: 404, json: { error: 'not found' }, headers });
  });
  await page.route('**/api/yield/lockstep', (r) =>
    r.fulfill({
      json: {
        vaults: null,
        markets: {
          updatedAt: Date.now(),
          rows: [
            {
              asset: 'ETH',
              venue: 'derive',
              slug: market.slug,
              perp: 'short',
              expiry: settles * 1000,
              open: true,
              apy: 0.4,
              apyStress: 0.1,
              breakevenFundingApr: 0.05,
            },
          ],
        },
      },
    }),
  );
  await page.route('**/api/yield/margin', (r) => r.fulfill({ json: { im: 90, mm: 67 } }));
  const derive = [];
  await page.route('**/api/derive/mainnet/**', async (r) => {
    const req = r.request(),
      method = req.url().split('/mainnet/')[1],
      body = req.postDataJSON();
    derive.push([method, body, req.headers()]);
    const reply = (result) => r.fulfill({ json: { id: 'x', result } });
    const q = market.chain.quotes.find((x) => [x.callName, x.putName].includes(body.instrument_name));
    if (method === 'public/get_instrument')
      return reply({
        instrument_name: body.instrument_name,
        amount_step: '0.01',
        minimum_amount: '0.1',
        tick_size: '0.1',
        option_details: body.instrument_name.endsWith('PERP') ? null : { expiry: settles },
      });
    if (method === 'public/get_ticker') {
      const call = q && body.instrument_name === q.callName;
      const [b, a] = q
        ? call
          ? [q.callBid, q.callAsk]
          : [q.putBid, q.putAsk]
        : [market.perp.bid, market.perp.ask];
      return reply({
        b: String(b),
        a: String(a),
        B: '500',
        A: '500',
        I: String(market.chain.spot),
        M: String((a + b) / 2),
        f: '0.00001',
      });
    }
    if (method === 'public/get_subaccounts') return reply({ subaccount_ids: [42] });
    if (method === 'public/margin_watch')
      return reply({
        subaccount_id: 42,
        margin_type: 'PM2',
        currency: 'ETH',
        subaccount_value: '20000',
        initial_margin: '15000',
        maintenance_margin: '16000',
        collaterals: [{ asset_name: 'USDC', amount: '20000', mark_value: '20000' }],
        positions,
      });
    if (method === 'public/get_tickers') {
      const tick = (b, a, m) => ({
        b: String(b),
        a: String(a),
        B: '500',
        A: '500',
        M: String(m),
        I: String(market.chain.spot),
      });
      return reply({
        tickers: Object.fromEntries(
          market.chain.quotes.flatMap((x) => [
            [x.callName, tick(x.callBid, x.callAsk, x.callMark)],
            [x.putName, tick(x.putBid, x.putAsk, x.putMark)],
          ]),
        ),
      });
    }
    if (method === 'public/get_onchain_action_history')
      return reply({ actions: [], pagination: { num_pages: 1 } });
    return r.fulfill({ json: { id: 'x', error: { code: 1, message: 'Not in this test: ' + method } } });
  });
  await injectWallets(page);
  await page.addInitScript(
    ([owner, key, until, watch]) => {
      const stored = { currency: 'ETH', subaccountId: 42, sessionKey: key, expirySec: until, perpBook: true };
      localStorage.setItem(
        'lockstep:exec:mainnet:' + owner + ':ETH',
        JSON.stringify({ ...stored, optionBook: true, stage: 'open' }),
      );
      if (watch) localStorage.setItem(watch, JSON.stringify({ id: 'watch-1', telegram: null, auto: true }));
    },
    [address, tradingKey, settles + 30 * 86400, auto ? 'lockstep:watch:derive:42:ETH:' + settles : null],
  );
  return { market, settles, calls, derive };
}

test('Markets offers to bring USDC over, unless it is on Derive already', async ({ page }) => {
  const venue = await yieldVenue(page, {});
  let free = '55';
  await page.routeWebSocket(/^wss?:/, (ws) =>
    ws.onMessage((raw) => {
      const { id, method } = JSON.parse(raw);
      const result = {
        'public/get_subaccounts': { subaccount_ids: [42] },
        'public/margin_watch': {
          subaccount_id: 42,
          margin_type: 'PM2',
          subaccount_value: free,
          initial_margin: free,
          positions: [],
          collaterals: [],
        },
      }[method];
      if (result) ws.send(JSON.stringify({ id, result }));
    }),
  );
  await page.goto('/#yield/explore/' + venue.market.slug);
  await connect(page);
  await page.locator('#hedgeAmt').fill('5000');
  const y = page.locator('#yieldPage'),
    need = y.locator('.need');
  await expect(need).toContainText('You need 5,000 USDC on Ethereum');
  await expect(y).toContainText('and 55 on Derive');
  await expect(page.locator('#hedgeGo')).toHaveText('Bridge USDC');
  await page.locator('#hedgeGo').click();
  await expect(page.locator('#fundTitle')).toHaveText('Get USDC on Ethereum');
  await page.locator('#fundClose').click();
  // What is on Derive is enough: nothing to bring.
  free = '15000';
  await page.reload();
  await expect(y).toContainText('and 15,000 on Derive');
  await page.locator('#hedgeAmt').fill('5000');
  await expect(need).toHaveCount(0);
  await expect(page.locator('#hedgeGo')).toHaveText('Open position');
});

test('Yield opens through the keeper at a protected price and follows the order until it fills', async ({
  page,
}) => {
  let looks = 0;
  const job = {
    id: 'job-1',
    currency: 'ETH',
    slice: 5,
    deadline: Date.now() + 1800000,
    limit: -20,
    limitNet: -22,
  };
  let units;
  const venue = await yieldVenue(page, {
    keeper(path, body) {
      if (path === '/keeper/execute') units = body.units;
      if (path.startsWith('/keeper/execute')) {
        const filled = path.endsWith('/status') && ++looks > 1 ? units : 0;
        return {
          ...job,
          units,
          filled,
          left: units - filled,
          status: filled ? 'done' : 'working',
          ...(filled ? { watchId: 'watch-1', telegram: null } : {}),
        };
      }
    },
  });
  await page.goto('/#yield/explore/' + venue.market.slug);
  await connect(page);
  await page.locator('#hedgeAmt').fill('5000');
  await expect(page.locator('#hedgePick')).toContainText('ETH');
  await page.getByRole('button', { name: /^Close and reopen/ }).click();
  await expect(page.locator('.foot').filter({ has: page.locator('#hedgeGo') })).toContainText('cannot withdraw');
  await page.locator('#hedgeGo').click();
  const panel = page.locator('.order');
  // the account's own key and margin are reused, so nothing is signed or moved
  await panel
    .getByRole('button', { name: /^(Start|Continue|Find|Choose)/ })
    .last()
    .click();
  await panel.getByRole('radio', { name: /Subaccount #42, with money/ }).click();
  await panel
    .getByRole('button', { name: /^(Continue|Use|Start)/ })
    .last()
    .click();
  await expect(panel).toContainText('no transaction needed');
  await expect(panel).toContainText('at no worse than the last 30 minutes');
  expect(venue.calls).toHaveLength(0);
  await panel.getByRole('button', { name: 'Execute at a protected price' }).click();
  await expect(panel.getByRole('button', { name: 'Hold to stop' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Hold to stop' })).toHaveCount(0, { timeout: 10000 });
  await expect
    .poll(() =>
      page.evaluate(
        (k) => JSON.parse(localStorage.getItem(k))?.id,
        'lockstep:watch:derive:42:ETH:' + venue.settles,
      ),
    )
    .toBe('watch-1');
  const [[path, order]] = venue.calls;
  expect(path).toBe('/keeper/execute');
  const q = venue.market.chain.quotes.find((x) => x.callName === order.legs.call);
  expect(order).toMatchObject({
    owner: address,
    subaccountId: 42,
    sessionKey: tradingKey,
    direction: 'buyFwd',
    strike: q.strike,
    legs: { call: q.callName, put: q.putName, perp: 'ETH-PERP' },
    optionBook: true,
    watch: { mode: 'auto', rollMinApy: 0.25, optionExpiry: venue.settles, capital: 5000 },
  });
  expect(order.units * 100).toBeCloseTo(Math.round(order.units * 100), 6);
  expect(venue.derive.some(([method]) => /order|execute|send_rfq|transfer/.test(method))).toBe(false);
  expect(await page.evaluate(() => window.requests.some(([, m]) => /sign|sendTransaction/i.test(m)))).toBe(false);
});

// 2 ETH long forward at the first strike of the saved market, hedged by `perp`
function forwardPosition(perp = '-2') {
  const feed = JSON.parse(readFileSync(new URL('./yield-market.json', import.meta.url)));
  const q = feed.opportunities[0].chain.quotes[0];
  const day = new Date(expiry * 1000).toISOString().slice(0, 10).replaceAll('-', '');
  const leg = (name, amount, price) => ({
    instrument_name: name.replace(/-\d{8}-/, '-' + day + '-'),
    amount,
    average_price: String(price),
    mark_price: String(price),
    unrealized_pnl: '1',
    cumulative_funding: '3',
    pending_funding: '0',
    creation_timestamp: Date.now() - 5 * 86400000,
  });
  return [
    leg(q.callName, '2', q.callMark),
    leg(q.putName, '-2', q.putMark),
    ...(perp === '0' ? [] : [leg('ETH-PERP', perp, feed.opportunities[0].perp.mark)]),
  ];
}

test('Yield closes through the keeper with a price floor, and falls back to the book when asked', async ({
  page,
}) => {
  let bookOnly = false;
  const view = (more) => ({
    id: 'job-2',
    currency: 'ETH',
    units: 2,
    slice: 2,
    deadline: Date.now() + 60000,
    ...more,
  });
  const venue = await yieldVenue(page, {
    auto: true,
    positions: forwardPosition(),
    keeper(path) {
      if (path === '/keeper/status') return { id: 'watch-1', roll: null, rolling: false, autoRehedge: false };
      if (path === '/keeper/reopen') return { roll: 0.5, rolling: false };
      if (path === '/keeper/close') return { status: 'working', jobId: 'job-2' };
      if (path === '/keeper/execute/book-only') bookOnly = true;
      if (path.startsWith('/keeper/execute'))
        return bookOnly
          ? view({ filled: 2, left: 0, status: 'done' })
          : view({ filled: 0.5, left: 1.5, status: 'asking' });
    },
  });
  await page.goto('/#yield/portfolio');
  await connect(page);
  const y = page.locator('.held-positions');
  await expect(y).toContainText('Auto-close on');
  await y.getByRole('button', { name: 'Settings' }).click();
  await y.getByRole('button', { name: /Reopen after expiry/ }).click();
  await y.getByRole('button', { name: '50%', exact: true }).click();
  await expect(y).toContainText('if APY ≥ 50%');
  expect(venue.calls.at(-1)).toEqual(['/keeper/reopen', expect.objectContaining({ id: 'watch-1', minApy: 0.5 })]);

  await y.getByRole('button', { name: 'Settings' }).click();
  await y.getByRole('button', { name: 'Close now' }).click();
  await expect(y).toContainText('Close everything now?');
  await expect(y).toContainText('at the protected price');
  expect(venue.calls.some(([path]) => path === '/keeper/close')).toBe(false);
  await y.getByRole('button', { name: 'Close now' }).click();
  await expect(y).toContainText('Out of quotes');
  const [, close] = venue.calls.find(([path]) => path === '/keeper/close');
  expect(close.id).toBe('watch-1');
  expect(Number.isFinite(close.acceptEdge)).toBe(true);
  await y.getByRole('button', { name: 'Use the book' }).click();
  await expect(y).toContainText('Closed by the keeper');
  expect(venue.calls.at(-1)).toEqual(['/keeper/execute/book-only', { id: 'job-2' }]);
});

test('Yield does not call auto-close off when this browser cannot know, and still closes with the wallet', async ({
  page,
}) => {
  await yieldVenue(page, { positions: forwardPosition() });
  await page.addInitScript(() => localStorage.clear());
  // the wallet's own way in reads the account over Derive's socket, without a key
  await page.routeWebSocket(/^wss?:/, (ws) =>
    ws.onMessage((raw) => {
      const { id, method } = JSON.parse(raw);
      const result =
        method === 'public/get_subaccounts'
          ? { subaccount_ids: [42] }
          : {
              subaccount_id: 42,
              margin_type: 'PM2',
              risk_universe_id: 1,
              subaccount_value: '20000',
              positions: forwardPosition(),
              collaterals: [],
            };
      ws.send(JSON.stringify({ id, result }));
    }),
  );
  await page.goto('/#yield/explore');
  await connect(page);
  const y = page.locator('.held-positions');
  await expect(y).toContainText('Opened in another browser');
  await expect(y).not.toContainText('Auto-close off');
  await expect(y.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
  await y.getByRole('button', { name: 'Close position' }).click();
  await expect(y).toContainText('Close it with your wallet');
  await page.getByRole('button', { name: 'Close one with your wallet instead' }).click();
  await expect(page.locator('#yieldPage').getByRole('button', { name: 'Close position' }).last()).toBeVisible();
});

test('Yield asks once more before auto-close is turned on', async ({ page }) => {
  const venue = await yieldVenue(page, { positions: forwardPosition() });
  await page.goto('/#yield/explore');
  await connect(page);
  const y = page.locator('.held-positions');
  await y.getByRole('button', { name: 'Turn on' }).click();
  await expect(y).toContainText('Twice would trade twice');
  await expect(y.getByRole('button', { name: 'Yes, turn on' })).toBeVisible();
  expect(venue.calls).toHaveLength(0);
});

test('Yield flags a missing perpetual and has the keeper hedge it', async ({ page }) => {
  const venue = await yieldVenue(page, {
    auto: true,
    positions: forwardPosition('-1.5'),
    keeper: (path) =>
      path === '/keeper/rehedge'
        ? { note: 'Reopened 0.5 ETH-PERP.', traded: 0.5 }
        : path === '/keeper/status'
          ? { id: 'watch-1', roll: null }
          : null,
  });
  await page.goto('/#yield/portfolio');
  await connect(page);
  const y = page.locator('.held-positions');
  await expect(y).toContainText('Perp missing');
  await expect(y).toContainText('0.5 ETH of the forward is unhedged');
  await y.getByRole('button', { name: 'Hedge', exact: true }).click();
  await expect(y).toContainText('Reopened 0.5 ETH-PERP');
  expect(venue.calls).toEqual([['/keeper/rehedge', { id: 'watch-1' }]]);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('Home asks again by itself when a balance could not be read', async ({ page }) => {
  let asked = 0;
  await page.route('**/api/yield/lockstep', (route) => {
    asked++;
    return route.fulfill({ status: 503, json: { error: { code: 'LOCKSTEP_UNAVAILABLE', message: 'Loading' } } });
  });
  await injectWallets(page);
  await page.goto('/#home');
  await connect(page);
  await expect(page.locator('.notice').first()).toContainText('Some balances are missing', { timeout: 30000 });
  const first = asked;
  await expect.poll(() => asked, { timeout: 25000 }).toBeGreaterThan(first);
  // The figures stay on screen while it looks again.
  await expect(page.locator('#hNet .bone')).toHaveCount(0);
});

test('A page that waits for its data shows its shape, and nothing of it is left afterwards', async ({ page }) => {
  let arrive;
  const data = new Promise((resolve) => (arrive = resolve));
  await page.route('**/api/**', async (route) => {
    await data;
    return route.fallback();
  });
  const shapes = (box) => page.locator(box + ' .bone').filter({ visible: true });
  await page.goto('/#credit');
  await expect(shapes('#lendRoute')).not.toHaveCount(0);
  // It says so to people who cannot see it, and no figure is made up meanwhile.
  await expect(page.locator('#lendRoute [role=status]')).toHaveText('Loading vaults.');
  await expect(page.locator('#lendPage .result')).not.toContainText('$');
  const top = async (id) => Math.round((await page.locator(id).boundingBox()).y);
  const amounts = await top('#lendPage .term');
  // The light is one animation, and it stands still for people who asked for less motion.
  const moving = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'pass').length);
  expect(await moving()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await moving()).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const [hash, box] of [
    ['#borrow', '#borrowRoute'],
    ['#leverage', '#levRoute'],
    ['#perps', '.t-book'],
    ['#options', '#optionsPage'],
    ['#yield', '#yieldPage'],
    ['#swap', '#swRoute'],
  ]) {
    await page.goto('/' + hash);
    await expect(shapes(box)).not.toHaveCount(0);
  }
  await page.goto('/#credit');
  arrive();
  await expect(page.locator('#lendRoute')).toContainText('APY');
  await expect(shapes('#lendPage')).toHaveCount(0);
  // What is above did not move when the figures came.
  await expect.poll(async () => Math.abs((await top('#lendPage .term')) - amounts)).toBeLessThan(4);
  for (const [hash, box] of [
    ['#borrow', '#borrow'],
    ['#leverage', '#levPage'],
    ['#options', '#optionsPage .picks'],
  ]) {
    await page.goto('/' + hash);
    await expect(shapes(box)).toHaveCount(0);
  }
});
