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
  { id: 42161, name: 'Arbitrum', mainnet: true },
  { id: 8453, name: 'Base', mainnet: true },
  { id: 1, name: 'Ethereum', mainnet: true },
];
const token = (id) => ({
  chainId: id,
  symbol: 'USDC',
  name: 'USD Coin',
  priceUSD: '1',
  decimals: 6,
  address: id === 42161 ? '0xaf88d065e77c8cc2239327c5edb3a432268e5831' : '0x' + '44'.repeat(20),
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
      if (path === '/v1/chains') return send({ chains });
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
  await page.reload();
  await expect(page.locator('#connect')).toHaveAttribute('title', address);
  const calls = await page.evaluate(() => window.requests);
  expect(calls.some(([name, method]) => name === 'Second' && method === 'eth_accounts')).toBe(true);
  expect(calls.every(([name, method]) => name === 'Second' && !/sign|send|requestAccounts/i.test(method))).toBe(
    true,
  );
  await page.locator('#disconnect').click();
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
  await page.locator('#wdClose').click();
  expect((await page.evaluate(() => window.requests)).every(([, method]) => !/sign|send/i.test(method))).toBe(
    true,
  );
});
test('Derive ladder, covered calls and cash-secured puts', async ({ page }) => {
  await page.goto('/#options');
  await expect(page.locator('#opUnders')).toContainText('ETH');
  await expect(page.locator('#opChain')).not.toBeEmpty();
  for (const [strategy, heading] of [
    ['calls', 'Covered call'],
    ['puts', 'Cash-secured put'],
  ]) {
    await page.locator('#opNav a[href="#options/' + strategy + '"]').click();
    await expect(page.locator('#ryskTitle')).toHaveText(heading);
    await expect(page.locator('#ryskStrikes button').first()).toBeVisible();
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
  await page.locator('#collateral').fill('0.00001');
  await expect(page.locator('#rows tr').first().getByRole('button', { name: 'Borrow' })).toBeDisabled();
  await expect(page.locator('#collateral')).toHaveValue('0.00001');
  await expect(page.locator('#best button.cta')).toBeDisabled();
  await page.locator('#creditNav [href="#lend"]').click();
  await page.locator('#lendRows tr').first().getByRole('button', { name: 'Deposit' }).click();
  await expect(page.locator('#walletChoices button')).toHaveCount(2);
  await page.locator('#walletCancel').click();
  expect(await page.evaluate(() => window.requests)).toHaveLength(0);
});

test('Yield stays in Vess through vault details, filters, market details and portfolio', async ({ page }) => {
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
  await y.getByRole('button', { name: 'Deposit', exact: true }).click();
  await y.getByLabel('You deposit').fill('50');
  await expect(y.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await y.getByRole('button', { name: 'Close vault ticket' }).click();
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
  await expect(y).toContainText('No order will be submitted');
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await y.getByRole('link', { name: 'Portfolio' }).click();
  await expect(y).toContainText('Connect the wallet');
  await y.getByRole('link', { name: 'How it works' }).click();
  await expect(y).toContainText('Managed vaults');
  await expect(y.locator('a[href^="http"]')).toHaveCount(0);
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
    tx('maxMint(address)', 'uint256', 2000000000000000000n),
    tx('maxWithdraw(address)', 'uint256', 3000000n),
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
  await y.getByRole('button', { name: 'Claim USDC' }).click();
  await cancel('Claim USDC', '3.0 USDC');
  await y.getByRole('button', { name: 'Claim shares' }).click();
  await cancel('Claim shares', '2.0 lockstepUSDC');
  expect((await page.evaluate(() => window.requests)).every(([, name]) => !/send|sign/i.test(name))).toBeTruthy();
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
  const ticket = page.locator('.y-ticket');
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
