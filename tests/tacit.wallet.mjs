import { createServer } from 'vite';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { Wallet, hexlify, toUtf8Bytes } from 'ethers';
const wallet = Wallet.createRandom();
const message = [
  'Tacit identity',
  '',
  'Signing this creates your Tacit private key. Anyone who has this signature controls all of your Tacit funds.',
  '',
  'Sign it only in a Tacit app you trust. Every Tacit app asks for exactly this message.',
  '',
  'network: mainnet',
  'version: 1',
].join('\n');
const server = await createServer({ server: { host: '127.0.0.1', port: 5173 } });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 930 } });
  page.setDefaultTimeout(6500);
  await page.addInitScript(
    ({ owner, message, signature }) => {
      if (window === top) {
        localStorage.setItem('vess-privacy', 'on');
        return;
      }
      if (location.port !== '5195') return;
      window.calls = [];
      const provider = {
        isMetaMask: true,
        on() {},
        removeListener() {},
        async request({ method, params }) {
          window.calls.push(method);
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [owner];
          if (method === 'eth_chainId') return '0x1';
          if (method === 'personal_sign' && params[0] === message && params[1] === owner) return signature;
          if (method === 'eth_getCode') return '0x';
          throw Object.assign(Error('declined'), { code: 4001 });
        },
      };
      window.ethereum = provider;
      window.addEventListener('eip6963:requestProvider', () =>
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: {
              info: { uuid: 'rabby', name: 'Rabby Wallet', rdns: 'io.rabby', icon: 'data:image/svg+xml,' },
              provider,
            },
          }),
        ),
      );
    },
    {
      owner: wallet.address.toLowerCase(),
      message: hexlify(toUtf8Bytes(message)),
      signature: await wallet.signMessage(message),
    },
  );
  await page.route('**/*', (r) => (r.request().url().startsWith('http://127.0.0.1:') ? r.continue() : r.abort()));
  page.on('response', (r) => {
    if (r.status() >= 400) console.log(r.url());
  });
  await page.goto('http://127.0.0.1:5173/#borrow');
  await page.route('**/api/privacy/tacit', (r) =>
    r.fulfill({ json: { ready: true, attestedHeight: 900000, confirmations: 3 } }),
  );
  await page.getByText('Check relay and BTC sync').click();
  await page.getByText(/Relay online/).waitFor();
  await page.getByText('Open Tacit Borrow').click();
  await page.getByText('Load Tacit wallet').click();
  const f = page.frameLocator('iframe[title^=Tacit]');
  await f.locator('#btc-mine [data-mine=open]').click();
  await f.locator('[data-in=eth]').waitFor();
  assert.equal(await f.locator('[data-in=paste]').count(), 0);
  const frame = page.frames().find((f) => f.url().includes('5195'));
  assert.equal(await frame.evaluate(() => document.referrer), '');
  await f.locator('[data-in=eth]').click();
  await frame.waitForFunction(() => sessionStorage.getItem('tacit-tab-key-v2') !== null);
  const methods = await frame.evaluate(() => window.calls);
  assert.equal(methods.filter((x) => x === 'personal_sign').length, 2);
  assert.ok(!methods.includes('eth_sendTransaction'));
  assert.equal(await page.evaluate(() => sessionStorage.getItem('tacit-tab-key-v2')), null);
  assert.equal(await frame.evaluate(() => sessionStorage.getItem('tacit-tab-key-v1')), null);
  console.log('Verified wallet unlock, sealed session and origin isolation with a disposable account.');
  await page.getByRole('dialog').getByText('Close', { exact: true }).click();
  await page.goto('http://127.0.0.1:5173/#swap');
  await page.getByText('Open Tacit swaps').click();
  await page.getByText('Load Tacit wallet').click();
  await page.locator('iframe[title^=Tacit]').waitFor({ state: 'visible', timeout: 18000 });
  await f.getByText('Swap privately', { exact: true }).first().waitFor();
  // The upstream unlock dialog also contains two hidden passphrase fields.
  assert.equal(await f.locator('input[type=password]:visible, [data-in=paste]:visible').count(), 0);
  assert.equal(await f.locator('input[type=password][id$="-hex"]:enabled').count(), 0);
  console.log('Verified the private swap screen.');
  await page.getByRole('dialog').getByText('Close', { exact: true }).click();
  await page.goto('http://127.0.0.1:5173/#swap');
  await page.getByText('Open Starfish').click();
  await page.getByText('Load Tacit wallet').click();
  await page.locator('iframe[title^=Tacit]').waitFor({ state: 'visible', timeout: 18000 });
  await f.getByRole('tablist', { name: 'Starfish beta' }).waitFor();
  await f.locator('#sfc-amt').waitFor();
  assert.equal(await f.locator('[data-tab=deposit]').getAttribute('aria-selected'), 'true');
  assert.equal(await f.locator('[data-in=paste]:visible').count(), 0);
  console.log('Verified the Tacit pool screen.');
} finally {
  await browser.close();
  await server.close();
}
