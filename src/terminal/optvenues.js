import { ethers } from 'ethers';

// Derive options session and order signing.
const OPTV = ((root) => {
  const E = ethers;
  const API = '';

  // ---------- Derive ----------
  const DERIVE = {
    domain: {
      name: 'Matching',
      version: '1.0',
      chainId: 1,
      verifyingContract: '0xeB8d770ec18DB98Db922E9D83260A585b9F0DeAD',
    },
    types: {
      Action: [
        { name: 'subaccountId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'module', type: 'address' },
        { name: 'data', type: 'bytes' },
        { name: 'expiry', type: 'uint256' },
        { name: 'owner', type: 'address' },
        { name: 'signer', type: 'address' },
      ],
    },
    WITHDRAW: '0x9d0E8f5b25384C7310CB8C6aE32C8fbeb645d083',
    USDC_ASSET: '0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b',
    TRADE: '0xB8D20c2B7a1Ad2EE33Bc50eF10876eD3035b5e7b',
    SESSION: '0xe330CF64ff6EbF41699aad344Cb21d78db1D2bb6',
    SCOPE_TRADE_OPTION: 6, // trade:orderbook:option (derive-ts auth/scopes.ts)
  };
  const e18 = (x) => E.parseUnits(String(+(+x).toFixed(12)), 18);
  const deriveNonce = () => String(BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(Math.random() * 1e6)));
  const deriveOrderData = (x, { price, amount, maxFee, subaccountId, isBid }) =>
    E.AbiCoder.defaultAbiCoder().encode(
      ['address', 'uint256', 'int256', 'int256', 'uint256', 'uint256', 'bool'],
      [x.asset, BigInt(x.subId), e18(price), e18(amount), e18(maxFee), BigInt(subaccountId), isBid],
    );
  // Derive V3 accepts native USDC units in JSON and 12-decimal amounts in the signed action.
  function deriveWithdrawal(params, preview) {
    const { signer, recipient, subaccount_id, amount_in_underlying, nonce, max_fee_usd, signature_expiry_sec } =
      params;
    const owner = E.getAddress(signer);
    if (owner !== E.getAddress(recipient) || params.asset_name !== 'USDC' || params.force_batch !== false)
      throw Error('Invalid withdrawal terms.');
    const data = E.AbiCoder.defaultAbiCoder().encode(
      ['address', 'uint256', 'address', 'uint256', 'bool'],
      [DERIVE.USDC_ASSET, E.parseUnits(max_fee_usd, 18), owner, BigInt(amount_in_underlying) * 1000000n, false],
    );
    const action = {
      subaccountId: subaccount_id,
      nonce,
      module: DERIVE.WITHDRAW,
      data,
      expiry: signature_expiry_sec,
      owner,
      signer: owner,
    };
    if (
      preview.encoded_data !== data ||
      E.getAddress(preview.owner) !== owner ||
      E.getAddress(preview.expected_signer) !== owner ||
      E.getAddress(preview.module) !== DERIVE.WITHDRAW ||
      preview.typed_data_hash !== E.TypedDataEncoder.hash(DERIVE.domain, DERIVE.types, action)
    ) {
      throw Error('Derive withdrawal preview does not match your request.');
    }
    return action;
  }
  const deriveSessionData = (key, expirySec, scopes, subaccountIds = []) =>
    E.AbiCoder.defaultAbiCoder().encode(
      ['address', 'uint256', 'uint256[]', 'uint256[]'],
      [E.getAddress(key), expirySec, scopes, subaccountIds],
    );
  /** signer: ethers Signer (wallet or session key Wallet) */
  async function deriveSignAction(signer, a) {
    return signer.signTypedData(DERIVE.domain, DERIVE.types, {
      subaccountId: BigInt(a.subaccountId),
      nonce: BigInt(a.nonce),
      module: a.module,
      data: a.data,
      expiry: BigInt(a.expiry),
      owner: a.owner,
      signer: a.signer,
    });
  }
  async function deriveHeaders(wallet, signer) {
    const ts = String(Date.now());
    return {
      'x-derivewallet': wallet,
      'x-derivetimestamp': ts,
      'x-derivesignature': await signer.signMessage(ts),
    };
  }
  // Public portfolio lookups share one short-lived browser connection. This keeps
  // 300 different wallets from competing for the server's 5 public requests/s.
  let publicSocket,
    publicId = 0,
    closeTimer,
    offlineUntil = 0,
    nextRead = 0;
  const pending = new Map(),
    lookups = new Map();
  function publicLookup(method, params) {
    const key = JSON.stringify([method, params]);
    if (lookups.has(key)) return lookups.get(key);
    const read = new Promise((resolve, reject) => {
      clearTimeout(closeTimer);
      if (!publicSocket) {
        const ws = (publicSocket = new root.WebSocket('wss://api.derive.xyz/v3/ws'));
        ws.onclose = () => {
          if (ws !== publicSocket) return;
          publicSocket = null;
          offlineUntil = Date.now() + 30000;
          for (const done of pending.values()) done(null);
        };
        ws.onmessage = (event) => {
          if (ws !== publicSocket) return;
          let data;
          try {
            data = JSON.parse(event.data);
          } catch {
            return;
          }
          pending.get(data?.id)?.(data);
        };
      }
      const ws = publicSocket,
        id = ++publicId;
      let timer;
      const done = (message) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        if (!pending.size && ws === publicSocket)
          closeTimer = setTimeout(() => {
            publicSocket = null;
            ws.close();
          }, 15000);
        if (!message) {
          offlineUntil = Date.now() + 30000;
          resolve(deriveRelayCall(method, params, {}));
        } else if (message.error) reject(Error('Derive: ' + message.error.message));
        else resolve(message.result);
      };
      pending.set(id, done);
      timer = setTimeout(() => done(null), 6000);
      const send = () => {
        if (!pending.has(id)) return;
        const wait = nextRead - Date.now();
        if (wait > 0) return setTimeout(send, wait);
        nextRead = Date.now() + 260;
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch {
          done(null);
        }
      };
      if (ws.readyState === 1) send();
      else ws.addEventListener('open', send, { once: true });
    }).finally(() => lookups.delete(key));
    lookups.set(key, read);
    return read;
  }
  async function deriveCall(method, params, headers = {}) {
    if (
      root.location &&
      root.WebSocket &&
      Date.now() >= offlineUntil &&
      !Object.keys(headers).length &&
      ['public/get_subaccounts', 'public/margin_watch'].includes(method)
    )
      return publicLookup(method, params);
    return deriveRelayCall(method, params, headers);
  }
  async function deriveRelayCall(method, params, headers) {
    const r = await fetch(`${API}/api/derive/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(params),
    });
    const j = await r.json().catch(() => ({}));
    if (j.result !== undefined) return j.result;
    const e = j.error || {};
    throw Object.assign(
      new Error(
        `Derive: ${e.message || r.status}${e.data ? ' (' + (typeof e.data === 'string' ? e.data : JSON.stringify(e.data)) + ')' : ''}`,
      ),
      { rejected: Number.isInteger(e.code) && r.status < 500 },
    );
  }

  const OPTV = {
    DERIVE,
    deriveWithdrawal,
    deriveOrderData,
    deriveSessionData,
    deriveSignAction,
    deriveHeaders,
    deriveCall,
    deriveNonce,
  };

  return OPTV;
})(window);

export { OPTV };
