import { test, expect } from 'playwright/test';
import { Interface, Wallet } from 'ethers';
import { assets } from '../src/privacy/routes.js';

const owner = '0x' + '1'.repeat(40),
  recipient = '0x' + '2'.repeat(40),
  deposit = '0x' + '3'.repeat(40),
  hash = '0x' + '4'.repeat(64);
const [from, to] = assets;
const amount = '1000000000',
  out = '990000000';
const data = new Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer', [
  deposit,
  amount,
]);
function fixture() {
  const route = {
    userOp: 'tx',
    quoteId: '0x' + 'a'.repeat(64),
    expiresAt: Math.floor(Date.now() / 1000) + 180,
    output: { token: to, amount: out, minAmountOut: out },
    routeDetails: {
      bridgeDetails: {
        protocol: { name: 'changenow' },
        inputTokenAddress: from.address,
        outputTokenAddress: to.address,
        amountIn: amount,
        amountOut: out,
        minAmountOut: out,
      },
    },
    txData: { kind: 'evm_tx', object: { to: from.address, data, chainId: 42161, value: '0' } },
  };
  return {
    success: true,
    result: {
      originChainId: 42161,
      destinationChainId: 8453,
      userAddress: owner,
      receiverAddress: recipient,
      quoteType: 'EXACT_INPUT',
      input: { token: from, amount },
      routes: [route],
    },
  };
}
async function start(page, privateMode = true) {
  await page.addInitScript(
    ({ owner, hash, privateMode }) => {
      if (privateMode) localStorage.setItem('vess-privacy', 'on');
      window.methods = [];
      const provider = {
        async request({ method, params }) {
          window.methods.push(method);
          if (window.shield) {
            const response = window.shield(method, params);
            if (response !== undefined) return response;
          }
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.changed || owner];
          if (method === 'eth_chainId') return '0xa4b1';
          if (method === 'eth_sendTransaction') {
            window.tx = params[0];
            return hash;
          }
          throw Error('Unsupported ' + method);
        },
      };
      window.addEventListener('eip6963:requestProvider', () =>
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: { info: { uuid: 'rabby', name: 'Rabby Wallet' }, provider },
          }),
        ),
      );
    },
    { owner, hash, privateMode },
  );
  const requests = [];
  await page.route('**/*', (r) => {
    const url = new URL(r.request().url());
    if (url.hostname === '127.0.0.1' && !url.pathname.startsWith('/api/')) return r.continue();
    requests.push(url.href);
    return r.abort();
  });
  await page.routeWebSocket(/^wss?:/, (ws) => {
    requests.push(ws.url());
    ws.close();
  });
  await page.goto('/#swap');
  return requests;
}
async function fill(page) {
  await page.getByLabel('Send USDC').fill('1000');
  await page.getByLabel('Receive on Base').fill(recipient);
  await page.getByRole('button', { name: 'Choose wallet' }).click();
  await page.getByRole('button', { name: 'Rabby Wallet' }).click();
}
test('private launch skips wallet access, public lookups and feeds across every section', async ({ page }) => {
  const requests = await start(page);
  await expect(page.getByRole('switch', { name: 'Privacy mode' })).toBeChecked();
  await page.setViewportSize({ width: 375, height: 812 });
  for (const view of [
    'credit',
    'borrow',
    'lend',
    'leverage',
    'pt',
    'fixed',
    'home',
    'perps',
    'swap/spot',
    'yield',
    'options',
    'swap',
  ]) {
    await page.goto('/#' + view);
    await expect(
      page.locator(
        ['perps', 'options', 'swap/spot'].includes(view) ? '.private-perps:visible .pp-bar' : '.pv-head',
      ),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  }
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
  await expect(page.locator('#connect')).toHaveCount(0);
});
test('privacy persists across reloads and leaving needs confirmation', async ({ page }) => {
  await start(page, false);
  const toggle = page.getByRole('switch', { name: 'Privacy mode' });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  page.once('dialog', (d) => d.dismiss());
  await toggle.click();
  await expect(toggle).toBeChecked();
  page.once('dialog', (d) => d.accept());
  await toggle.click();
  await expect(toggle).not.toBeChecked();
});
test('Incognito requests a private direct route, sends exactly one transfer and keeps no local wallet record', async ({
  page,
}) => {
  const requests = await start(page);
  await fill(page);
  await page.route('https://public-backend.socket.tech/v3/swap/quote**', (route) => {
    const q = new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      incognito: 'true',
      refundAddress: owner,
      userAddress: owner,
      receiverAddress: recipient,
      userOps: 'tx',
      inputAmount: amount,
    });
    expect(route.request().headers().referer).toBeUndefined();
    return route.fulfill({ json: fixture() });
  });
  await page.getByText('Get private quote').click();
  await expect(page.locator('.pv dl')).toContainText('990.0 USDC');
  await expect(page.locator('.pv dl')).toContainText(deposit);
  await page.getByText('Confirm in wallet').click();
  await expect(page.locator('.pv dl')).toContainText(hash);
  let paid = out;
  await page.route('https://public-backend.socket.tech/v3/swap/status**', (r) =>
    r.fulfill({
      json: {
        success: true,
        result: {
          quoteId: fixture().result.routes[0].quoteId,
          status: 'COMPLETED',
          origin: { chainId: 42161, userAddress: owner, txHash: hash },
          destination: {
            chainId: 8453,
            receiverAddress: recipient,
            txHash: '0x' + 'f'.repeat(64),
            output: [{ token: to, amount: paid }],
          },
        },
      },
    }),
  );
  await page.getByText('Check status').click();
  await expect(page.getByText('Provider status · COMPLETED')).toBeVisible();
  paid = '1';
  await page.getByText('Check status').click();
  await expect(page.getByText(/Status unavailable/)).toBeVisible();
  expect(await page.evaluate(() => window.tx)).toEqual({
    from: owner,
    to: from.address,
    chainId: '0xa4b1',
    value: '0x0',
    data,
  });
  expect(await page.evaluate(() => window.methods.filter((x) => x === 'eth_sendTransaction'))).toHaveLength(1);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(owner);
  expect(requests).toEqual([]);
});
test('rejects public routes, changed transfers, stale quotes and account changes without broadcasting', async ({
  page,
}) => {
  const requests = await start(page);
  await fill(page);
  let current = fixture();
  await page.route('https://public-backend.socket.tech/v3/swap/quote**', (r) => r.fulfill({ json: current }));
  for (const tamper of [
    (r) => (r.routeDetails.bridgeDetails.protocol.name = 'other'),
    (r) => (r.txData.object.data = data.slice(0, -1) + '1'),
    (r) => (r.expiresAt = 0),
  ]) {
    current = fixture();
    tamper(current.result.routes[0]);
    await page.getByText('Get private quote').click();
    await expect(page.getByRole('status').filter({ hasText: 'No verified private quote' })).toBeVisible();
    await expect(page.getByText('Confirm in wallet')).toHaveCount(0);
  }
  current = fixture();
  await page.getByText('Get private quote').click();
  await page.evaluate(() => (window.changed = '0x' + '6'.repeat(40)));
  await page.getByText('Confirm in wallet').click();
  await expect(page.getByText(/Check the network/)).toBeVisible();
  expect(await page.evaluate(() => window.methods)).not.toContain('eth_sendTransaction');
  expect(requests).toEqual([]);
});
test('NEAR checks access before sharing addresses and requires explicit advanced confidentiality', async ({
  page,
}) => {
  const requests = await start(page);
  await page.getByLabel('Provider').selectOption('near');
  await fill(page);
  let near = false,
    advanced = false;
  await page.route('**/api/privacy', (r) => r.fulfill({ json: { near } }));
  await page.route('**/api/privacy/near/quote', (r) =>
    r.fulfill({
      json: {
        quoteRequest: {
          ...r.request().postDataJSON(),
          swapType: 'EXACT_INPUT',
          confidentiality: advanced ? 'advanced' : 'basic',
        },
        quote: {
          amountIn: amount,
          amountOut: out,
          minAmountOut: out,
          depositAddress: deposit,
          deadline: new Date(Date.now() + 120000).toISOString(),
        },
      },
    }),
  );
  await page.getByText('Get private quote').click();
  await expect(page.getByText(/No addresses were submitted/)).toBeVisible();
  near = true;
  await page.getByText('Get private quote').click();
  await expect(page.getByText(/No verified private quote/)).toBeVisible();
  advanced = true;
  await page.getByText('Get private quote').click();
  await expect(page.locator('.pv dl')).toContainText('NEAR Confidential Intents');
  expect(requests).toEqual([]);
});

test('wallet change before quoting does not share the previous account with a provider', async ({ page }) => {
  const requests = await start(page);
  await fill(page);
  await page.evaluate(() => (window.changed = '0x' + '8'.repeat(40)));
  await page.getByText('Get private quote').click();
  await expect(page.getByText(/Your wallet changed/)).toBeVisible();
  expect(requests).toEqual([]);
});
test('private credit and perps keep trading in Vess', async ({ page }) => {
  const requests = await start(page);
  for (const section of ['credit', 'perps']) {
    await page.goto('/#' + section);
    await expect(page.locator('main a[target=_blank]:visible')).toHaveCount(0);
  }
  expect(requests).toEqual([]);
});

for (const credit of [false, true])
  test(
    (credit ? 'Credit' : 'Swap') +
      ' shield USDT pins the Zama implementation and bundles the exact approval and wrap once',
    async ({ page }) => {
      const requests = await start(page);
      const abi = new Interface([
        'function underlying() view returns(address)',
        'function rate() view returns(uint256)',
        'function paused() view returns(bool)',
        'function isBlocked(address) view returns(bool)',
        'function maxTotalSupply() view returns(uint256)',
        'function inferredTotalSupply() view returns(uint256)',
        'function balanceOf(address) view returns(uint256)',
        'function allowance(address,address) view returns(uint256)',
        'function approve(address,uint256)',
        'function wrap(address,uint256)',
      ]);
      const usdt = '0xdac17f958d2ee523a2206206994597c13d831ec7',
        wrapper = '0xae0207c757aa2b4019ad96edd0092ddc63ef0c50';
      const values = {
        underlying: usdt,
        rate: 1,
        paused: false,
        isBlocked: false,
        maxTotalSupply: 1000000000000n,
        inferredTotalSupply: 0,
        balanceOf: 50000000,
        allowance: 0,
      };
      const replies = Object.fromEntries(
        Object.entries(values).map(([fn, value]) => [
          abi.getFunction(fn).selector,
          abi.encodeFunctionResult(fn, [value]),
        ]),
      );
      await page.evaluate((replies) => {
        window.shield = (method, params) => {
          if (method === 'eth_chainId') return '0x1';
          if (method === 'eth_getStorageAt')
            return window.badProxy
              ? '0x' + '00'.repeat(32)
              : '0x' + '00'.repeat(12) + '2abad2203eba104b52cf040cccfa100df15687f8';
          if (method === 'eth_call') return replies[params[0].data.slice(0, 10)];
          if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } };
          if (method === 'wallet_sendCalls') {
            window.batch = params[0];
            return { id: 'batch123' };
          }
        };
      }, replies);
      if (credit) await page.goto('/#credit/zama');
      else await page.getByRole('combobox', { name: 'Provider' }).selectOption('zama');
      await page.getByRole('textbox', { name: 'Shield USDT' }).fill('10');
      await page.getByRole('button', { name: 'Choose wallet' }).click();
      await page.getByRole('button', { name: 'Rabby Wallet' }).click();
      await page.getByText('Review shield').click();
      await expect(page.locator('.pv dl')).toContainText('10.0 USDT → 10.0 cUSDT');
      await page.evaluate(() => (window.badProxy = true));
      await page.getByText('Confirm in wallet').click();
      await expect(page.getByText(/Check the network/)).toBeVisible();
      expect(await page.evaluate(() => window.batch)).toBeUndefined();
      await page.evaluate(() => (window.badProxy = false));
      await page.getByText('Confirm in wallet').click();
      await expect(page.getByText('batch123')).toBeVisible();
      expect(await page.evaluate(() => window.batch)).toMatchObject({
        chainId: '0x1',
        from: owner,
        atomicRequired: true,
        calls: [
          { to: usdt, data: abi.encodeFunctionData('approve', [wrapper, 10000000]), value: '0x0' },
          { to: wrapper, data: abi.encodeFunctionData('wrap', [owner, 10000000]), value: '0x0' },
        ],
      });
      expect(await page.evaluate(() => window.methods.filter((m) => /send|sign/i.test(m)))).toEqual([
        'wallet_sendCalls',
      ]);
      expect(requests).toEqual([]);
    },
  );

test('private protocols require explicit reads, reject network mismatches and flag expired routes', async ({
  page,
}) => {
  const requests = await start(page);
  await page.route('https://rest.cosmos.directory/osmosis/**', (r) => {
    const path = r.request().url();
    const json = path.includes('client_status')
      ? { status: 'Expired' }
      : path.includes('client_states')
        ? { client_state: { chain_id: 'penumbra-1', latest_height: { revision_height: '100' } } }
        : {
            channel: {
              connection_hops: ['connection-2730'],
              counterparty: { channel_id: 'channel-4' },
              state: 'STATE_OPEN',
            },
          };
    return r.fulfill({ json });
  });
  await page.getByText('Check Penumbra route').click();
  await expect(page.getByText(/Do not send funds/)).toBeVisible();
  await page.route('https://aztec-mainnet.drpc.org/**', (r) =>
    r.fulfill({ json: { jsonrpc: '2.0', id: 1, result: { l1ChainId: 11155111 } } }),
  );
  await page.getByText('Verify Aztec network').click();
  await expect(page.getByText(/Currently unavailable/)).toBeVisible();
  await page.route('**/api/privacy/flashbots', (r) => {
    expect(r.request().postDataJSON()).toEqual({ hash });
    return r.fulfill({ json: { status: 'PENDING', seenInMempool: true } });
  });
  await page.getByLabel('Transaction hash').fill('bad');
  await page.getByText('Check Protect status').click();
  await expect(page.getByText(/32-byte/)).toBeVisible();
  await page.getByLabel('Transaction hash').fill(hash);
  await page.getByText('Check Protect status').click();
  await expect(page.getByText(/Also seen in the public mempool/)).toBeVisible();
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});
test('NEAR funds a distinct Hyperliquid perps wallet with 8 decimal USDC and no downgrade', async ({ page }) => {
  const requests = await start(page);
  await page.goto('/#perps');
  await page.getByText('Fund Hyperliquid with NEAR Intents').click();
  const panel = page.locator('.pv-fund');
  await panel.getByLabel('Fund with USDC').fill('1000');
  const address = panel.getByLabel('Receive on Hyperliquid Perps');
  await address.fill(owner);
  await panel.getByText('Choose wallet').click();
  await panel.getByText('Rabby Wallet').click();
  await panel.getByText('Get private quote').click();
  await expect(panel.getByText(/Enter a different destination/)).toBeVisible();
  await address.fill(recipient);
  await page.route('**/api/privacy', (r) => r.fulfill({ json: { near: true } }));
  await page.route('**/api/privacy/near/quote', (r) => {
    const q = r.request().postDataJSON();
    expect(q).toMatchObject({
      recipient,
      refundTo: owner,
      destinationAsset: '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054',
    });
    return r.fulfill({
      json: {
        quoteRequest: { ...q, confidentiality: 'advanced', swapType: 'EXACT_INPUT' },
        quote: {
          amountIn: amount,
          amountOut: '99912345678',
          minAmountOut: '99000000000',
          depositAddress: deposit,
          deadline: new Date(Date.now() + 120000).toISOString(),
        },
      },
    });
  });
  await panel.getByText('Get private quote').click();
  await expect(panel.getByText('999.12345678 USDC')).toBeVisible();
  expect(requests).toEqual([]);
});

async function openVenue(page, name, section = 'perps') {
  await page.goto('/#' + section);
  await page
    .getByRole('button', { name: name === 'Paradex' ? /^Paradex/ : /NEAR Intents \+ Hyperliquid/ })
    .click();
  const panel = page.getByRole('region', { name, exact: true });
  await panel.getByText('Choose wallet').click();
  await panel.getByText('Rabby Wallet').click();
  return panel;
}

for (const section of ['perps', 'options', 'swap/spot'])
  test(
    'Paradex ' + section + ' uses a memory-only trade grant, validates increments and sends one reviewed order',
    async ({ page }) => {
      const requests = await start(page);
      const options = section === 'options',
        spot = section === 'swap/spot';
      const symbol = spot ? 'BTC-USD' : options ? 'BTC-USD-1JAN35-58000-P' : 'BTC-USD-PERP';
      let cancelled = false;
      const account = '0x1234';
      const submitted = [];
      let grant,
        revoked = false;
      await page.evaluate(() => {
        window.shield = (method) => (method === 'eth_signTypedData_v4' ? '0x' + '1'.repeat(130) : undefined);
      });
      await page.route('https://api.prod.paradex.trade/**', (r) => {
        const req = r.request(),
          url = new URL(req.url()),
          p = url.pathname;
        expect(req.headers().referer).toBeUndefined();
        const ok = (json) => r.fulfill({ json });
        if (options && (p === '/v1/markets' || p === '/v1/markets/summary')) {
          expect(url.searchParams.get('asset_kind')).toBe('OPTION');
          expect(url.searchParams.get('base_asset')).toBe('BTC');
          const contract = {
            symbol,
            asset_kind: 'OPTION',
            base_currency: 'BTC',
            quote_currency: 'USD',
            settlement_currency: 'USDC',
            market_kind: 'cross',
            trading_mode: 'STANDARD',
            min_notional: '10',
            price_tick_size: '0.1',
            order_size_increment: '0.001',
            max_order_size: '10',
            strike_price: '58000',
            option_type: 'PUT',
            open_at: Date.UTC(2024, 0, 1),
            expiry_at: Date.UTC(2035, 0, 1, 8),
            mark_price: '1900',
            volume_24h: '5',
          };
          return ok({
            results: [
              {
                ...contract,
                symbol: symbol.slice(0, -1) + 'C',
                option_type: 'CALL',
                bid: '1800',
                ask: '1900',
                volume_24h: '1',
              },
              contract,
              { ...contract, symbol: 'BTC-USD-1JAN23-58000-P', expiry_at: Date.UTC(2023, 0, 1) },
              { ...contract, symbol: 'BTC-USD-1JAN35-57000-P' },
            ],
          });
        }
        if (spot && p === '/v1/balance')
          return ok({ results: [{ token: 'BTC', size: '0.02', average_entry_price_usd: '55000' }] });
        if (spot && (p === '/v1/markets' || p === '/v1/markets/summary'))
          expect(url.searchParams.get('asset_kind')).toBe('SPOT');
        if (p === '/v1/markets')
          return ok({
            results: [
              {
                symbol,
                asset_kind: spot ? 'SPOT' : 'PERP',
                quote_currency: 'USD',
                settlement_currency: 'USDC',
                open_at: Date.UTC(2024, 0, 1),
                market_kind: 'cross',
                trading_mode: 'STANDARD',
                base_currency: 'BTC',
                price_tick_size: '0.1',
                order_size_increment: '0.00001',
                max_order_size: '100',
                min_notional: '10',
              },
            ],
          });
        if (p === '/v1/markets/summary')
          return ok({
            results: [{ symbol, mark_price: '60001', funding_rate: '0.0001', funding_interval_minutes: 480 }],
          });
        if (options && p.startsWith('/v1/orderbook/')) return ok({ bids: [], asks: [] });
        if (p === '/v1/onboarding') return ok({ exists: true, account_signer_type: 'eip191', address: account });
        if (p === '/v2/sessions') {
          grant = req.postDataJSON().grant;
          return ok({ grant_id: 'mock', accounts: [account], expires_at: grant.expiresAt * 1000 });
        }
        if (p.startsWith('/v1/auth/')) return ok({ jwt_token: 'stub' });
        if (p === '/v1/positions')
          return ok({
            results: [
              { status: 'OPEN', market: symbol, side: 'LONG', size: '0.02', average_entry_price: '55000' },
            ],
          });
        if (p === '/v1/orders' && req.method() === 'POST') {
          submitted.push(req.postDataJSON());
          return ok({ id: '123', status: 'NEW' });
        }
        if (p === '/v1/orders/123' && req.method() === 'DELETE') {
          cancelled = true;
          return ok({});
        }
        if (p === '/v1/orders')
          return ok({
            results:
              (spot || options) && submitted.length && !cancelled
                ? [{ id: '123', type: 'LIMIT', market: symbol, side: 'SELL', size: '0.01', price: '1900' }]
                : [],
          });
        if (p === '/v2/sessions/mock' && req.method() === 'DELETE') {
          revoked = true;
          expect(url.search).toBe('');
          return ok({});
        }
        return r.abort();
      });
      const panel = await openVenue(page, 'Paradex', section);
      if (options) {
        await expect(panel.locator('.po-contract')).toContainText('CALL');
        await expect(panel.getByText('No resting orders')).toBeVisible();
        await expect(panel.getByRole('button', { name: 'Select market' })).toContainText('1JAN35');
        await panel.getByRole('button', { name: 'Select market' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.locator('option')).toHaveCount(1);
        await dialog.getByRole('button', { name: 'PUT' }).click();
        await expect(dialog.locator('.pk-row')).toHaveCount(1);
        await dialog.getByText('58000 PUT').click();
        await expect(panel.locator('.po-contract')).toContainText('PUT');
      }
      expect(grant).toBeUndefined();
      await panel.getByText(/Authorize Paradex/).click();
      await expect(
        panel
          .getByRole('row')
          .filter({ hasText: spot ? 'BTC' : 'LONG' })
          .getByText('0.02'),
      ).toBeVisible({
        timeout: 5000,
      });
      expect(grant.scopes).toEqual(['trade']);
      expect(grant.expiresAt - grant.issuedAt).toBeLessThanOrEqual(900);
      await panel.getByLabel('Size (BTC)').fill('0.01');
      await panel.getByLabel('Limit price').fill('60000.01');
      await panel.getByText('Review limit order').click();
      await expect(panel.getByText(/Use size steps/)).toBeVisible();
      await panel.getByLabel('Limit price').fill(options ? '1900' : '60000');
      if (spot) await expect(panel.getByLabel('Reduce only')).toHaveCount(0);
      else {
        await panel.getByText('Reduce only', { exact: true }).click();
        await expect(panel.getByLabel('Reduce only')).toBeChecked();
      }
      await panel.getByRole('button', { name: spot ? 'Sell' : 'Sell / Short', exact: true }).click();
      await panel.getByText('Review limit order').click();
      expect(submitted).toEqual([]);
      await panel.getByText('Confirm sell on Paradex').click();
      await expect(panel.getByText('Paradex order 123 · NEW')).toBeVisible();
      expect(submitted).toHaveLength(1);
      expect(submitted[0]).toMatchObject({
        market: symbol,
        side: 'SELL',
        ...(spot ? {} : { flags: ['REDUCE_ONLY'] }),
        price: options ? '1900' : '60000',
        size: '0.01',
        type: 'LIMIT',
        instruction: 'GTC',
      });
      if (spot) expect(submitted[0].flags ?? []).toEqual([]);
      if (spot || options) {
        await panel.getByText('Open orders').click();
        page.once('dialog', (d) => d.accept());
        await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(panel.getByText('No open limit orders')).toBeVisible();
        expect(cancelled).toBe(true);
      }
      await panel.getByText(/Revoke session/).click();
      await expect(panel.getByText(/session ended/)).toBeVisible();
      expect(revoked).toBeTruthy();
      expect(await page.evaluate(() => window.methods.filter((x) => x === 'eth_signTypedData_v4'))).toHaveLength(
        1,
      );
      expect(requests).toEqual([]);
    },
  );

test('Hyperliquid only signs for the selected account, keeps original asset IDs and supports cancellation', async ({
  page,
}) => {
  const requests = await start(page);
  const wallet = Wallet.createRandom();
  await page.exposeFunction('signMock', ({ domain, types, message }) => {
    delete types.EIP712Domain;
    return wallet.signTypedData(domain, types, message);
  });
  await page.evaluate((address) => {
    window.changed = address;
    window.shield = (method, params) =>
      method === 'eth_signTypedData_v4' ? window.signMock(JSON.parse(params[1])) : undefined;
  }, wallet.address);
  const actions = [];
  await page.route('https://api.hyperliquid.xyz/**', (r) => {
    const req = r.request(),
      body = req.postDataJSON();
    expect(req.headers().referer).toBeUndefined();
    const ok = (json) => r.fulfill({ json });
    if (body.type === 'metaAndAssetCtxs')
      return ok([
        {
          universe: [
            { name: 'OLD', isDelisted: true },
            { name: 'BTC', szDecimals: 5 },
          ],
        },
        [{}, { markPx: '60000', funding: '0.0001' }],
      ]);
    if (body.type === 'candleSnapshot')
      return ok([{ t: 1700000000000, o: '59000', c: '60000', h: '60100', l: '58000', v: '12' }]);
    if (body.type === 'l2Book')
      return ok({ levels: [[{ px: '59000', sz: '0.1' }], [{ px: '61000', sz: '0.2' }]] });
    if (body.type === 'clearinghouseState') return ok({ assetPositions: [] });
    if (body.type === 'frontendOpenOrders')
      return ok(
        actions.length === 1
          ? [{ orderType: 'Limit', coin: 'BTC', side: 'B', sz: '0.01', limitPx: '59000', oid: 456 }]
          : [],
      );
    actions.push(body.action);
    return ok({
      status: 'ok',
      response: { data: { statuses: [actions.length === 1 ? { resting: { oid: 456 } } : 'success'] } },
    });
  });
  const panel = await openVenue(page, 'Hyperliquid');
  await panel.getByText('Load positions and orders').click();
  await panel.getByLabel('Size (BTC)').fill('0.01');
  await panel.locator('.ob .bid').click();
  await expect(panel.getByLabel('Limit price')).toHaveValue('59000');
  await panel.getByText('Review limit order').click();
  expect(actions).toEqual([]);
  await panel.getByText('Confirm buy on Hyperliquid').click();
  await expect(panel.getByText('Resting order 456')).toBeVisible();
  expect(actions[0].orders[0]).toMatchObject({ a: 1, b: true, s: '0.01', p: '59000', r: false });
  await panel.getByRole('button', { name: 'Open orders' }).click();
  page.once('dialog', (d) => d.accept());
  await panel.getByText('Cancel', { exact: true }).click();
  await expect(panel.getByText('Order cancelled.')).toBeVisible();
  expect(actions[1]).toEqual({ type: 'cancel', cancels: [{ a: 1, o: 456 }] });
  await page.evaluate(() => (window.changed = '0x' + '2'.repeat(40)));
  await panel.getByText('Refresh positions and orders').click();
  await expect(panel.getByText(/Wallet changed/)).toBeVisible();
  expect(actions).toHaveLength(2);
  expect(requests).toEqual([]);
});
test('private Perps requests only the chosen venue and updates candles, depth and ticket with the market', async ({
  page,
}) => {
  const requests = await start(page);
  const paths = [];
  await page.route('https://api.prod.paradex.trade/**', (r) => {
    const u = new URL(r.request().url());
    paths.push(u.pathname);
    expect(r.request().headers().referer).toBeUndefined();
    const ok = (json) => r.fulfill({ json });
    const coins = ['BTC', 'ETH'];
    if (u.pathname === '/v1/markets')
      return ok({
        results: coins.map((base_currency) => ({
          base_currency,
          symbol: base_currency + '-USD-PERP',
          asset_kind: 'PERP',
          market_kind: 'cross',
          trading_mode: 'STANDARD',
          price_tick_size: '0.1',
          order_size_increment: '0.001',
          max_order_size: '100',
          min_notional: '10',
        })),
      });
    if (u.pathname === '/v1/markets/summary')
      return ok({
        results: coins.map((coin) => ({
          symbol: coin + '-USD-PERP',
          mark_price: coin === 'BTC' ? '60001' : '3100',
          funding_rate: '0.0001',
          funding_interval_minutes: 480,
          price_change_rate_24h: '0.005',
        })),
      });
    if (u.pathname === '/v1/markets/klines') {
      const eth = u.searchParams.get('symbol') === 'ETH-USD-PERP';
      return ok({
        results: [
          [1700000000000, eth ? 3100 : 60000, eth ? 3150 : 60300, eth ? 3000 : 59000, eth ? 3120 : 60200, 10],
        ],
      });
    }
    if (u.pathname.startsWith('/v1/orderbook/'))
      return ok({
        bids: [[u.pathname.includes('ETH') ? '3099' : '60000', '0.2']],
        asks: [[u.pathname.includes('ETH') ? '3101' : '60002', '0.4']],
      });
    return r.abort();
  });
  await page.goto('/#perps');
  const venue = page.getByRole('region', { name: 'Paradex', exact: true });
  await expect(venue.locator('.pp-ticket')).toBeVisible();
  expect(paths).toEqual([]);
  await venue.getByRole('button', { name: /^Paradex/ }).click();
  await expect(venue.locator('.tv canvas').first()).toBeVisible();
  await expect(venue.locator('.pp-ohlc')).toContainText('BTC');
  await venue.getByRole('button', { name: '5m', exact: true }).click();
  await expect(venue.locator('.pp-ohlc')).toContainText('BTC · 5m');
  await venue.locator('.ob .ask').click();
  await expect(venue.getByLabel('Limit price')).toHaveValue('60002');
  await venue.getByRole('button', { name: 'Select market' }).click();
  await venue.getByRole('textbox', { name: 'Search markets' }).fill('eth');
  await page.getByRole('dialog').getByText('ETH-USD').click();
  await expect(venue.getByLabel('Limit price')).toHaveValue('');
  await expect(venue.locator('.pp-ohlc')).toContainText('ETH · 5m');
  await expect(venue.locator('.ob .bid')).toContainText('3,099');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(venue.locator('.pp-book')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect(paths.filter((p) => p === '/v1/markets')).toHaveLength(1);
  let attempts = 0;
  await page.route('https://api.hyperliquid.xyz/info', (r) => {
    expect(r.request().postDataJSON()).toEqual({ type: 'metaAndAssetCtxs' });
    attempts++;
    return r.fulfill({ status: 503, body: '' });
  });
  await venue.getByRole('button', { name: /NEAR Intents/ }).click();
  const other = page.getByRole('region', { name: 'Hyperliquid', exact: true });
  await expect(other.getByText('Hyperliquid markets unavailable')).toBeVisible();
  expect(attempts).toBe(1);
  await other.getByRole('button', { name: 'Retry' }).click();
  await expect(other.getByText('Hyperliquid markets unavailable')).toBeVisible();
  expect(attempts).toBe(2);
  await other.getByRole('button', { name: /^Paradex/ }).click();
  await expect.poll(() => paths.filter((p) => p === '/v1/markets').length).toBe(2);
  await expect(venue.locator('.pp-ohlc')).toContainText('ETH · 5m');
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});

test('private credit deep links never show public markets or unsupported providers', async ({ page }) => {
  const requests = await start(page);
  for (const route of ['credit', 'borrow', 'lend', 'pt', 'leverage', 'fixed']) {
    await page.goto('/#' + route);
    await expect(page.getByRole('heading', { name: 'Private credit', exact: true })).toBeVisible();
    await expect(page.locator('#creditNav, .private-credit table')).toHaveCount(0);
    await expect(
      page.getByText(/Load rates|PT Loop|Fixed Rates|Leverage|Shade Lend|Euler|Unlink/i),
    ).not.toBeVisible();
    const market = page.getByRole('region', { name: 'Tacit borrowing' });
    await expect(market.getByRole('heading', { name: 'cBTC → cUSD' })).toBeVisible();
    await expect(market.getByRole('button', { name: 'Check relay and BTC sync' })).toBeVisible();
  }
  await page.goto('/#home');
  await expect(page.getByText(/Euler via Unlink|Shade Lend/)).toHaveCount(0);
  await page.locator('.pv-grid a[href="#credit"]').click();
  await expect(page.getByRole('region', { name: 'Tacit borrowing' })).toBeVisible();
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});

test('private yield links resolve to Credit and the provider picker stays local until consent', async ({
  page,
}) => {
  const requests = await start(page);
  await page.setViewportSize({ width: 375, height: 812 });
  for (const route of ['yield', 'yield/vaults/old']) {
    await page.goto('/#' + route);
    await expect(page).toHaveURL(/#credit$/);
    await expect(page.locator('a[href^="#yield"]')).toHaveCount(0);
  }
  const picker = page.getByRole('navigation', { name: 'Credit providers' });
  for (const name of ['Zama', 'RAILGUN', 'Alpend', 'Tacit', 'Hinkal']) {
    const provider = picker.getByRole('link', { name: new RegExp('^' + name) });
    await provider.click();
    await expect(provider).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.pc-provider')).toContainText(name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await expect(page.locator('iframe')).toHaveCount(0);
    if (name === 'Zama') {
      await page.getByRole('textbox', { name: 'Shield USDT' }).fill('12.345678');
      await expect(page.locator('.pc-amount output')).toHaveText('12.345678');
      await expect(page.getByRole('combobox', { name: 'Provider' })).toHaveCount(0);
    }
    if (name === 'RAILGUN') {
      await expect(page.getByLabel('Your RAILGUN address')).toBeVisible();
      await expect(page.getByText('Read Arbitrum fees')).toBeVisible();
    }
  }
  await page.getByRole('button', { name: 'Open Hinkal' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.route('https://app.hinkal.pro/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: 'Wallet selection' }),
  );
  await page.getByText('Load Hinkal app').click();
  await expect(page.locator('iframe')).toHaveAttribute('src', 'https://app.hinkal.pro/');
  await expect(page.locator('iframe')).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});
test('private credit can check Tacit independently of wallet signing', async ({ page }) => {
  const requests = await start(page);
  await page.route('**/api/privacy/tacit', (r) =>
    r.fulfill({ json: { ready: true, attestedHeight: 981381, confirmations: 24 } }),
  );
  await page.goto('/#credit');
  const market = page.getByRole('region', { name: 'Tacit borrowing' });
  await expect(market).toBeVisible();
  const borrow = market.getByRole('button', { name: 'Open Tacit Borrow' });
  if (await market.getByText(/View only/).count()) await expect(borrow).toHaveCount(0);
  else await expect(borrow).toBeEnabled();
  await market.getByRole('button', { name: 'Check relay and BTC sync' }).click();
  await expect(market.getByRole('status')).toContainText('24 confirmations required');
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});

test('RAILGUN validates the recipient locally and rejects changed accounts before approval', async ({ page }) => {
  const requests = await start(page);
  await page.getByRole('button', { name: 'Shield USDC', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Shield USDC' })).toBeVisible();
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  await dialog.getByRole('button', { name: 'Choose wallet' }).click();
  await dialog.getByRole('button', { name: 'Rabby Wallet' }).click();
  await dialog.getByLabel('USDC on Arbitrum').fill('10');
  const recipient = dialog.getByLabel('Your RAILGUN address');
  await recipient.fill('0zk1' + 'a'.repeat(123));
  await dialog.getByRole('button', { name: 'Review shield' }).click();
  await expect(dialog.getByRole('status')).toContainText('Check the 0zk address');
  expect(await page.evaluate(() => window.methods)).toEqual(['eth_requestAccounts']);
  const abi = new Interface([
    'function decimals() view returns(uint8)',
    'function shieldFee() view returns(uint256)',
    'function tokenBlocklist(address) view returns(bool)',
    'function balanceOf(address) view returns(uint256)',
    'function allowance(address,address) view returns(uint256)',
  ]);
  const replies = Object.fromEntries(
    Object.entries({ shieldFee: 25, decimals: 6, tokenBlocklist: false, balanceOf: 10000000, allowance: 0 }).map(
      ([name, value]) => [abi.getFunction(name).selector, abi.encodeFunctionResult(name, [value])],
    ),
  );
  await page.evaluate((replies) => {
    window.shield = (method, params) => {
      if (method === 'eth_getStorageAt') return '0x' + '0'.repeat(24) + '4799527d8b767354ffc14e849cae94a644a1f221';
      if (method === 'eth_call') return replies[params[0].data.slice(0, 10)];
    };
  }, replies);
  await recipient.fill(
    '0zk1qyqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcrnrv7j6fe3z53lavxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxv90yekl',
  );
  await dialog.getByRole('button', { name: 'Review shield' }).click();
  const approve = dialog.getByRole('button', { name: 'Approve 10 USDC' });
  await expect(approve).toBeVisible();
  await page.evaluate(() => (window.changed = '0x' + '5'.repeat(40)));
  await approve.click();
  await expect(dialog.getByRole('status')).toContainText('wallet changed');
  expect(await page.evaluate(() => window.methods)).not.toContain('eth_sendTransaction');
  expect(requests).toEqual([]);
});

test('DefiLlama metadata never sets execution origins or prompts for a wallet', async ({ page }) => {
  const requests = await start(page);
  await page.goto('/#home');
  let reads = 0;
  await page.route('**/api/privacy/protocols', (r) => {
    if (++reads > 1) return r.fulfill({ status: 503, json: {} });
    const base = {
      name: 'Alpend',
      slug: 'alpend',
      chains: ['Canton'],
      category: 'Lending',
      tvl: 2345000,
      url: 'https://untrusted.example',
    };
    return r.fulfill({
      json: { protocols: [base, { ...base, slug: 'new', name: 'Unreviewed', category: 'Privacy', tvl: null }] },
    });
  });
  expect(reads).toBe(0);
  await page.getByText('Load DefiLlama protocols').click();
  const table = page.locator('.pv-directory');
  await expect(table.getByText('Data only')).toBeVisible();
  await table.getByText('Refresh protocols').click();
  await expect(table.getByRole('alert')).toHaveText('Refresh failed. Showing the previous list.');
  await table.getByLabel('Search privacy protocols').fill('Alpend');
  await expect(table.getByText('Unreviewed')).toHaveCount(0);
  await table.getByText('Lend & borrow').click();
  await page.getByText('Open Alpend').click();
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.route('https://app.alpend.com/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: 'Loop wallet' }),
  );
  await page.getByText('Load Alpend app').click();
  const frame = page.locator('iframe');
  await expect(frame).toHaveAttribute('src', 'https://app.alpend.com/');
  await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => window.methods)).toEqual([]);
});

test('RAILGUN tools keep addresses local, select networks and require provider consent', async ({ page }) => {
  const requests = await start(page);
  await page.goto('/#credit/railgun');
  await page.setViewportSize({ width: 375, height: 860 });
  const tools = page.locator('.rg-tools');
  const button = (label) => tools.getByRole('button', { name: label, exact: true });
  const select = tools.getByRole('combobox', { name: 'Network', exact: true });
  await expect(select.locator('option')).toHaveCount(5);
  for (const [network, symbol] of [
    ['1', 'DAI'],
    ['137', 'WPOL'],
    ['56', 'WBNB'],
    ['8453', 'WETH'],
    ['42161', 'USDT0'],
  ]) {
    await select.selectOption(network);
    await tools.getByRole('combobox', { name: 'Token', exact: true }).selectOption(symbol);
    await expect(tools.getByRole('heading')).toHaveText('Shield ' + symbol);
  }
  await button('Receive').click();
  const address = tools.getByLabel('Receiving address');
  await address.fill('0zk1' + 'a'.repeat(123));
  await button('Validate address').click();
  await expect(tools.getByText(/Check the full 0zk/)).toBeVisible();
  await address.fill(
    '0zk1qyqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcrnrv7j6fe3z53lavxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxv90yekl',
  );
  await button('Validate address').click();
  await expect(button('Copy 0zk address')).toBeVisible();
  await address.fill('');
  await expect(button('Copy 0zk address')).toHaveCount(0);
  await button('Wallet').click();
  for (const href of ['https://app.anon.inc/', 'https://facelessprivacy.eth.limo/wallet/']) {
    const link = tools.locator('a[href="' + href + '"]');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await button('Activity').click();
  await expect(tools.getByText(/No confirmed shields/)).toBeVisible();
  for (const [tab, action, url] of [
    ['Stake', 'Stake & claim', 'https://stakerail.fi/'],
    ['Stake', 'Review proposals', 'https://stakerail.fi/proposals'],
    ['Stake', 'Calculate rewards', 'https://stakerail.fi/yield-calculator'],
    ['Proofs', 'Check a transaction', 'https://ppoi.info/'],
    ['Proofs', 'Check flagged shields', 'https://ppoi.info/flagged-shields'],
    ['Protocol', 'Protocol metrics', 'https://railgun.org/'],
    ['Protocol', 'Audit reports', 'https://assets.railgun.org/docs/audits/'],
    ['Shield', 'More tokens', 'https://tokenshielder.com/'],
  ]) {
    await button(tab).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await button(action).click();
    await expect(tools.locator('iframe')).toHaveCount(0);
    await page.route(url, (r) => r.fulfill({ contentType: 'text/html', body: 'Provider' }));
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Load / }).click();
    await expect(dialog.locator('iframe')).toHaveAttribute('src', url);
    await expect(dialog.locator('iframe')).toHaveAttribute('referrerpolicy', 'no-referrer');
    await dialog.getByRole('button', { name: 'Close' }).click();
  }
  expect(await page.evaluate(() => window.methods)).toEqual([]);
  expect(requests).toEqual([]);
});
