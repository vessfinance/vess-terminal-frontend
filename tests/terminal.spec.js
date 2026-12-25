import { LIFI_ROUTERS } from '../src/terminal/contracts.js';
import { test, expect } from 'playwright/test';
import { AbiCoder, id, TypedDataEncoder } from 'ethers';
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
    if (url.hostname === 'api.merkl.xyz')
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
test('Home and all five credit routes render data and keep the ticket amount', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#hWelcome')).toBeVisible();
  await expect(page.locator('.mapwrap')).toHaveCount(0);
  await expect(page.locator('#connect')).toBeEnabled();
  await page.locator('[href="#credit"]').click();
  await expect(page.locator('#lendRows tr').first()).toContainText('USDC');
  await page.locator('#lendAmt').fill('250');
  for (const [hash, selector] of [
    ['borrow', 'rows'],
    ['pt', 'ptRows'],
    ['leverage', 'levRows'],
    ['fixed', 'fxRows'],
  ]) {
    await page.locator('#creditNav [href="#' + hash + '"]').click();
    await expect(
      page.locator('#' + selector + ' tr td.proto, #' + selector + ' tr td:nth-child(2)').first(),
    ).toBeVisible();
  }
  await page.locator('#creditNav [href="#lend"]').click();
  await expect(page.locator('#lendAmt')).toHaveValue('250');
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
  await expect(page.locator('#hPortfolio')).toBeVisible();
  await expect(page.locator('#hBalances')).toContainText('99');
  await expect(page.locator('#hExchanges')).toContainText('Derive');
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1440, height: 930 });
  await page.locator('[data-scope="all"]').click();
  await page.locator('#hSearch').fill('derive');
  await expect(page.locator('#hBalances')).toContainText('55');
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
test('Perps, chart, sidebar, Hyperliquid funding and withdrawal', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#perps');
  await connect(page);
  await expect(page.locator('#ppTv canvas').first()).toBeAttached();
  await expect(page.locator('#ppEq')).toContainText('100');
  await expect(page.locator('#railToggle')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#railToggle').click();
  await expect(page.locator('#railToggle')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect
    .poll(() => page.locator('#ppTv').evaluate((chart) => chart.scrollWidth - chart.clientWidth))
    .toBeLessThanOrEqual(1);
  await page.locator('#ppPickBtn').click();
  await expect(page.locator('#ppPkClose')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#ppPkRows .pk-row').first()).toBeInViewport({ ratio: 1 });
  await page.locator('#ppPkClose').click();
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
test('Derive ladder, covered calls and cash-secured puts', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#options');
  await connect(page);
  await page.locator('#deriveWithdraw').click();
  await page.locator('#wdSub').click();
  await expect(page.locator('#wdSubMenu button').first()).toContainText('55 USDC');
  await page.keyboard.press('Escape');
  await page.locator('#wdClose').click();
  await expect(page.locator('#opUnders')).toContainText('ETH');
  await expect(page.locator('#opChain')).not.toBeEmpty();
  for (const [strategy, heading] of [
    ['calls', 'Covered call'],
    ['puts', 'Cash-secured put'],
  ]) {
    await page.locator('#opNav a[href="#options/' + strategy + '"]').click();
    await expect(page.locator('#ryskTitle')).toHaveText(heading);
    await expect(page.locator('#ryskStrikes button').first()).toBeVisible();
    await page.locator('#ryskNetwork').click();
    const network = page.locator('#ryskNetworkMenu button').first();
    if (strategy === 'calls') await expect(network).toContainText('$99.50');
    else {
      await expect(network).toContainText('HyperEVM');
      await expect(network).not.toContainText('$99.50');
    }
    await page.keyboard.press('Escape');
  }
});
test('mobile drawer and swap route preview', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#burger').click();
  await page.locator('.side-nav [href="#swap"]').click();
  await expect(page.locator('#burger')).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => Number(await page.locator('#swOut').textContent())).toBe(0.05);
  await expect(page.locator('#swRoute')).toContainText('Best route');
  await page.locator('#swFromTok').click();
  await expect(page.locator('#swPick')).toBeVisible();
});

test('borrowing over the limit disables submission and a deposit offers wallet selection', async ({ page }) => {
  await injectWallets(page);
  await page.goto('/#borrow');
  await expect(page.locator('#rows tr').first().getByRole('button')).toHaveCount(1);
  await expect(page.locator('#best')).not.toContainText('Fund collateral');
  await page.locator('#collateral').fill('0.00001');
  await expect(page.locator('#rows tr').first().getByRole('button', { name: 'Borrow' })).toBeDisabled();
  await expect(page.locator('#collateral')).toHaveValue('0.00001');
  await expect(page.locator('#best button.cta')).toBeDisabled();
  await page.locator('#creditNav [href="#lend"]').click();
  const marketRow = page.locator('#lendRows tr').nth(1);
  await expect(marketRow.getByRole('button')).toHaveCount(1);
  await marketRow.locator('.proto').click();
  await expect(page.locator('#lendBest')).toContainText('Felix USDC');
  await expect(marketRow.locator('button')).toHaveText('Selected');
  await expect(page.locator('#walletDialog')).toBeHidden();
  await page.locator('#lendBest .cta').click();
  await expect(page.locator('#walletChoices button')).toHaveCount(2);
  await page.locator('#walletCancel').click();
  expect(await page.evaluate(() => window.requests)).toHaveLength(0);
});

test('Yield stays in Vess through vault details, filters, and market details', async ({ page }) => {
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
          rows: [
            {
              slug: 'lagoon-usdc',
              name: 'Lagoon',
              chain: 'Ethereum',
              estApy30: 0.23,
              nav: 1000,
              leverage: 2,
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

  const y = page.locator('.yield-page');
  await expect(y.locator('.y-card').first()).toContainText('23%');
  await expect(y.locator('.y-card').last()).toContainText('No current yield estimate');
  await expect(y).toContainText('Delayed');
  await y.locator('.y-card').first().click();
  await expect(page).toHaveURL(/#yield\/vaults\/lagoon-usdc$/);
  // the simple view comes first, the statistics stay folded
  await expect(y).toContainText('Estimated rate');
  await expect(y.getByText('Live positions')).toBeHidden();
  await y.getByText('Details', { exact: true }).click();
  await expect(y.getByText('Live positions')).toBeVisible();
  await y.getByLabel('You deposit').fill('50');
  await expect(y.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await y.getByRole('link', { name: 'Explore' }).click();
  const cards = y.locator('.y-markets .y-card');
  await expect(cards).toHaveCount(2);
  await y.getByRole('button', { name: 'Derive', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('14.2%');
  await expect(cards).toContainText('-2%');
  await y.getByRole('button', { name: 'ETH', exact: true }).click();
  await expect(y).toContainText('No markets match');
  await y.getByRole('button', { name: 'All venues' }).click();
  await cards.first().click();
  await expect(page).toHaveURL(/#yield\/explore\/eth-paradex-2027-01-29$/);
  await expect(y).toContainText('Loading live prices');
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expect(y.getByRole('link', { name: 'Portfolio' })).toHaveCount(0);
  await y.getByRole('link', { name: 'How it works' }).click();
  await expect(y).toContainText('Managed vaults');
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
  await page.locator('.y-nav').getByRole('link', { name: 'Stats' }).click();
  await expect(page).toHaveURL(/#yield\/stats$/);
  const y = page.locator('.yield-page');
  await expect(y.locator('.y-under > div > strong')).toHaveText('$5,000');
  const rows = y.locator('.y-table tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(y).toContainText('2 more self-custody positions');
  await expect(y).toContainText('Derive volume is unavailable');
  await expect(y).toContainText('Market data is unavailable');
  await y.getByRole('button', { name: 'Size' }).click();
  await expect(rows.first()).toContainText('ETH');
  await y.getByRole('button', { name: 'Size' }).click();
  await expect(rows.first()).toContainText('BTC');
  await expect(y.getByRole('link', { name: 'Safe on Arbitrum' })).toHaveAttribute('href', /arbiscan.*2222/);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  stats = null;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(y).toContainText('Self-custody positions are missing');
  await expect(y.locator('.y-under > div > strong')).toHaveText('$1,000');
});
test('Yield handles a missing feed and recovers from an outage', async ({ page }) => {
  let offline = true;
  await page.route('**/api/yield/lockstep', (route) =>
    offline
      ? route.fulfill({ status: 503, json: { error: { code: 'LOCKSTEP_UNAVAILABLE' } } })
      : route.fulfill({ json: { vaults: null, markets: { updatedAt: Date.now(), rows: [] } } }),
  );
  await page.goto('/#yield');
  await expect(page.locator('.yield-page')).toContainText('Lockstep data is unavailable');
  offline = false;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.locator('.yield-page')).toContainText('Vault data is unavailable');
  await page.locator('.y-nav a[href="#yield/explore"]').click();
  await expect(page.locator('.yield-page')).toContainText('No active markets');
});

test('Yield verifies Lagoon, reviews exact USDC amounts, withdrawals and claims without signing', async ({
  page,
}) => {
  const abi = AbiCoder.defaultAbiCoder();
  const tx = (signature, type, value) => [id(signature).slice(0, 10), abi.encode([type], [value])];
  const responses = Object.fromEntries([
    tx('asset()', 'address', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'),
    tx('symbol()', 'string', 'lockstepUSDC'),
    tx('decimals()', 'uint8', 18),
    tx('balanceOf(address)', 'uint256', 5000000000000000000n),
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
  await page.goto('/#yield/vaults/lagoon-usdc');
  await connect(page);
  const y = page.locator('.yield-page');
  await y.getByRole('button', { name: 'Deposit', exact: true }).click();
  await y.getByLabel('You deposit').fill('25.05');
  await expect(y).toContainText('20.04');
  const cancel = async (title, amount) => {
    await expect(page.locator('#reviewTitle')).toHaveText(title);
    await expect(page.locator('#reviewMessage')).toContainText(amount);
    await expect(page.locator('#reviewMessage')).toContainText(vault.contract);
    await page.locator('#reviewDialog button[value=cancel]').click();
  };
  await y.getByRole('button', { name: 'Review deposit' }).click();
  await cancel('Request deposit', 'Approve exactly 25.05 USDC');
  await y.locator('.y-ticket').getByRole('button', { name: 'Withdraw', exact: true }).click();
  await y.getByLabel('You withdraw').fill('6');
  await expect(y.getByRole('button', { name: 'Insufficient balance' })).toBeDisabled();
  await y.getByLabel('You withdraw').fill('1.5');
  await y.getByRole('button', { name: 'Review withdrawal' }).click();
  await cancel('Request withdrawal', '1.5 lockstepUSDC');
  // a settled request has to be claimed before a new one
  const settled = Object.fromEntries([
    tx('maxMint(address)', 'uint256', 2000000000000000000n),
    tx('maxWithdraw(address)', 'uint256', 3000000n),
  ]);
  Object.assign(responses, settled);
  await page.evaluate((v) => Object.assign(window.yieldCalls, v), settled);
  await y.getByRole('button', { name: 'Refresh position' }).click();
  await expect(y).toContainText('Claim what has settled first.');
  await expect(y.getByRole('button', { name: 'Review withdrawal' })).toBeDisabled();
  await y.getByRole('button', { name: 'Claim USDC' }).click();
  await cancel('Claim USDC', '3.0 USDC');
  await y.getByRole('button', { name: 'Claim shares' }).click();
  await cancel('Claim shares', '2.0 lockstepUSDC');
  expect((await page.evaluate(() => window.requests)).every(([, name]) => !/send|sign/i.test(name))).toBeTruthy();
});

test('Home counts Lockstep vault shares as a position and old Portfolio links open it', async ({ page }) => {
  const abi = AbiCoder.defaultAbiCoder();
  const contract = '0xfc5d859cdbb1e986cac4d77e8e43a6ebee3fc4b8';
  const reads = Object.fromEntries(
    [
      ['asset()', 'address', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'],
      ['symbol()', 'string', 'lockstepUSDC'],
      ['decimals()', 'uint8', 18],
      ['balanceOf(address)', 'uint256', 40000000000000000000n],
      ['maxWithdraw(address)', 'uint256', 3000000n],
    ].map(([signature, type, value]) => [id(signature).slice(0, 10), abi.encode([type], [value])]),
  );
  await injectWallets(page);
  await page.route('**/api/yield/lockstep', (route) =>
    route.fulfill({
      json: {
        vaults: {
          updatedAt: Date.now(),
          rows: [
            {
              slug: 'lagoon-usdc',
              name: 'Lagoon',
              chain: 'Ethereum',
              contract,
              price: 1.25,
              nav: 500,
              leverage: 2,
              estApy30: 0.2,
            },
          ],
        },
        markets: null,
      },
    }),
  );
  await page.route('https://ethereum-rpc.publicnode.com/**', (route) => {
    const req = route.request().postDataJSON();
    const reply = (r) => {
      const call = r.params?.[0];
      const vault = call?.to?.toLowerCase() === contract && reads[call.data?.slice(0, 10)];
      return {
        id: r.id,
        jsonrpc: '2.0',
        result: r.method === 'eth_chainId' ? '0x1' : vault || '0x' + '00'.repeat(32),
      };
    };
    return route.fulfill({
      json: Array.isArray(req) ? req.map(reply) : reply(req),
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.goto('/#yield/portfolio');
  await expect(page).toHaveURL(/#positions$/);
  await connect(page);
  const row = page.locator('#hRows tr').filter({ hasText: 'Lockstep Lagoon' });
  // 40 shares at $1.25 and $3 ready to claim
  await expect(row).toContainText('$53');
  await expect(row).toContainText('Ready to claim');
  await expect(page.locator('.pf-split .s')).toContainText('$53.00');
  await expect(page.locator('#hFunding')).toContainText('Funding positions');
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await row.getByRole('link', { name: 'Manage' }).click();
  await expect(page).toHaveURL(/#yield\/vaults\/lagoon-usdc$/);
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
  await page.getByText('Trade one quote with your wallet').click();
  const ticket = page.locator('details .y-ticket');
  await ticket.getByLabel('Size per leg').fill('0.1');
  await ticket.getByRole('button', { name: 'Request quote' }).click();
  await ticket.getByRole('button', { name: 'Review best quote' }).click();
  await expect(page.locator('#reviewMessage')).toContainText('Maximum fee $20');
  await expect(page.locator('#reviewMessage')).toContainText('sell 0.1 BTC-PERP');
  await page.locator('#reviewDialog button[value=cancel]').click();
  await ticket.getByRole('button', { name: 'Cancel request' }).click();
  await expect(ticket).toContainText('Quote request cancelled');
  expect(seen).not.toContain('execute_quote');
  expect(
    await page.evaluate(() => window.requests.some(([, method]) => /signTypedData|sendTransaction/.test(method))),
  ).toBe(false);
});

test('collapsed sidebar keeps its toggle and navigation inside the rail', async ({ page }) => {
  await page.goto('/');
  const side = page.locator('#side');
  await side.getByRole('button', { name: 'Collapse sidebar' }).click();
  const toggle = side.getByRole('button', { name: 'Expand sidebar' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(side.getByRole('navigation').getByRole('link')).toHaveCount(6);
  expect(
    await side.evaluate((rail) => {
      const bounds = rail.getBoundingClientRect();
      return (
        rail.scrollWidth === rail.clientWidth &&
        [...rail.querySelectorAll('a, img, #railToggle, .side-nav svg')].every((item) => {
          const box = item.getBoundingClientRect();
          return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right;
        })
      );
    }),
  ).toBe(true);
  await side.getByRole('link', { name: 'Credit' }).click();
  await expect(page.locator('#pageTitle')).toHaveText('Credit');
  await page.reload();
  await toggle.click();
  await expect(side.locator('.side-nav a span').first()).toBeVisible();
  await page.setViewportSize({ width: 740, height: 320 });
  await page.locator('#burger').click();
  await side.getByRole('button', { name: 'Close menu' }).click();
  await expect(side).toBeHidden();
  await page.locator('#burger').click();
  await side.getByRole('link', { name: 'Swap & Bridge' }).click();
  await expect(page.locator('#swFromTok')).toBeVisible();
});

test('main sections fit phones, tablets and desktop widths with the sidebar expanded', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('vess-sidebar', 'expanded'));
  await page.goto('/');
  for (const [hash, selector] of [
    ['home', '#hWelcome'],
    ['lend', '#lendRows button'],
    ['borrow', '#rows button'],
    ['pt', '#ptRows tr'],
    ['leverage', '#levRows tr'],
    ['fixed', '#fxRows tr'],
    ['perps', '#ppPickBtn'],
    ['options', '#opChain'],
    ['options/calls', '#ryskStrikes button'],
    ['swap', '#swFromTok'],
    ['yield/guide', '.yield-page h1'],
  ]) {
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hash);
    await expect(page.locator(selector).first()).toBeVisible();
    for (const width of [320, 390, 768, 901, 1024, 1181, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll('html, .market-nav, .panel-h, .table-wrap:has(#lendRows, #rows)')]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.id || el.className || el.tagName),
      );
      expect(overflow, hash + ' at ' + width).toEqual([]);
    }
  }
});

test('Merkl shows token, eligibility and claim link separately from market selection', async ({ page }) => {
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
  const row = page.locator('#lendRows tr').nth(1);
  await expect(page.locator('#lendMerkl')).toHaveText('Merkl rewards · 1');
  await page.locator('#lendMerkl').click();
  await expect(page.locator('#lendRows tr')).toHaveCount(1);
  await expect(page.locator('#lendBest')).toContainText('Felix USDC');
  await page.locator('#lendMerkl').click();
  await row.locator('summary').click();
  await expect(row).toContainText('Eligible depositors only.');
  await expect(page.locator('#lendBest')).toContainText('Gauntlet USDC');
  await row.locator('button').click();
  await expect(page.locator('#lendBest .merkl-rate')).toContainText('3.00% APR in MORPHO');
  await page.locator('#lendAmt').fill('123');
  await expect(page.locator('#lendBest')).toContainText('Felix USDC');
  await page.goto('/#portfolio');
  await connect(page);
  await expect(page.locator('#hRewards')).toContainText('MORPHO');
  await expect(page.locator('#hRewards a')).toHaveAttribute('href', 'https://app.merkl.xyz/users/' + address);
  await expect(page.locator('#hRewards a')).toContainText('Claim on Merkl');
  await expect(page.locator('#hRewards tbody tr').last().locator('td.num')).toHaveText(['2', '1', '6']);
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
  await page.goto('/#portfolio');
  await connect(page);
  await expect(page.locator('#hPortfolio .pf-shimmer').first()).toBeVisible();
  await expect(page.locator('#hPortfolio')).not.toContainText('$');
  finish();
  await expect(page.locator('#hBalances')).toContainText('SMALL');
  const net = await page.locator('#hPortfolio .pf-net').innerText();
  await page.locator('#hHideSmall').check();
  await expect(page.locator('#hBalances')).not.toContainText('SMALL');
  await expect(page.locator('#hPortfolio .pf-net')).toHaveText(net);
  await page.locator('#hChain').click();
  const network = page.locator('#hChainMenu button').first();
  await expect(network).toContainText('Ethereum');
  await expect(page.locator('#hChainMenu [data-value="5042"] img')).toHaveAttribute('src', '/networks/5042.svg');
  await expect(network).toContainText('$99.50');
  await expect(network).toContainText('99 USDC');
  await expect(page.locator('#hChainMenu')).not.toContainText('Holdings');
  await page.locator('#hChainMenu input').fill('ethereum');
  await page.locator('#hChainMenu input').press('Enter');
  await expect(page.locator('#hChain')).toHaveText('Ethereum');
  await page.goto('/#lend');
  await page.locator('#lendBest .fund-link').click();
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
  await page.goto('/#lend');
  await connect(page);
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
  await expect(page.locator('#hBalances')).toContainText('1.234567890123456789');
  await page.setViewportSize({ width: 360, height: 720 });
  await page.locator('#hChain').click();
  await expect(page.locator('#hChainMenu')).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#hChainMenu').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});

test('every supported network has a local, decodable logo without provider metadata', async ({ page }) => {
  const networks = Object.keys(LIFI_ROUTERS).map((id) => ({
    id: Number(id),
    name: 'Network ' + id,
    mainnet: true,
  }));
  await page.route('https://li.quest/v1/chains**', (route) => route.fulfill({ json: { chains: networks } }));
  await page.goto('/#swap');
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
  await page.locator('#best .cta').click();
  await expect(page.locator('#fundTarget')).toContainText('0.25 WETH more on Ethereum');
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
  await page.locator('#best .cta').click();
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
  await page.locator('#best .cta').click();
  await expect(page.locator('#reviewTitle')).toHaveText('Enable wallet batching');
  expect(await page.evaluate(() => window.bundle)).toBeUndefined();
  await page.locator('#reviewAccept').click();
  await expect.poll(() => page.evaluate(() => window.bundle?.calls.length)).toBe(4);
  expect(await page.evaluate(() => window.bundle)).toMatchObject({
    atomicRequired: true,
    from: address,
    chainId: '0x1',
  });
  await expect(page.locator('#best .cta')).toBeEnabled();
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
  await page.locator('#best .cta').click();
  await expect(page.locator('#reviewAccept')).toHaveText('Continue with 4 transactions');
  await page.locator('#reviewDialog button[value=cancel]').click();
  expect(await page.evaluate(() => window.requests.some(([, m]) => /send|sign/i.test(m)))).toBe(false);
});

test('A collateral transfer returns to the exact Borrow market for review without opening a loan', async ({
  page,
}) => {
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
  await page.locator('#rows tr').nth(1).getByRole('button', { name: 'Borrow' }).click();
  await expect(page.locator('#fundTarget')).toContainText('0.5 ETH more on Ethereum');
  await page.locator('#fundAmt').fill('1');
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundStatus')).toContainText('At least 0.5 ETH');
  await page.locator('#fundAmt').fill('90');
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundGo')).toContainText('Confirm 90 USDC');
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundGo')).toHaveText('Review loan');
  await page.reload();
  await expect(page.locator('#rows tr')).toHaveCount(2);
  await page.locator('#fundTrack').click();
  await page.locator('#fundGo').click();
  await expect(page.locator('#fundDialog')).toBeHidden();
  await expect(page.locator('#best .cta')).toHaveText('Borrow 500 USDC on Fluid');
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
  await page.locator('#collateral').fill('1');
  await page.locator('#rows tr').first().getByRole('button', { name: 'Borrow' }).click();
  await expect(page.locator('#fundTarget')).toContainText('0.6 WETH more on Celo to borrow 500 USDC');
  expect(await page.evaluate(() => window.requests.some(([, m]) => /switch|sign|send|Capabilities/.test(m)))).toBe(
    false,
  );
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
  const ticket = page.locator('.y-ticket').first();
  await ticket.getByLabel('Deposit').fill('5000');
  await ticket.getByRole('button', { name: 'Open position' }).click();
  const panel = page.locator('#lockstep-portal');
  await panel.getByRole('button', { name: 'Continue' }).click();
  await expect(panel.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await panel.getByLabel('I understand the risks').check();
  await panel.getByRole('button', { name: 'Continue' }).click();
  await panel.getByRole('button', { name: /35%/ }).click();
  await panel.getByRole('button', { name: 'Continue' }).click();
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
    watch: { mode: 'auto', rollMinApy: 0.35, optionExpiry: venue.settles, capital: 5000 },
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
  const y = page.locator('.yield-page');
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
  const y = page.locator('.yield-page');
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
