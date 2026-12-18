import { ethers } from 'ethers';

// Hyperliquid client: msgpack action hashing, both signing schemes,
// Hyperliquid's number formats, and the info/exchange REST calls. Mirrors hyperliquid-python-sdk/utils/signing.py.
const HL = ((root) => {
  const E = ethers;
  const HL = { api: 'https://api.hyperliquid.xyz', mainnet: true };

  // ---------- msgpack: same bytes as Python's msgpack.packb for what HL actions contain ----------
  // (maps in insertion order, strings, non-negative ints, bools, null, arrays). Floats are refused:
  // HL actions carry prices and sizes as strings, and a float would silently change the hash.
  const be = (n, k) => Array.from({ length: k }, (_, i) => Number((BigInt(n) >> BigInt(8 * (k - 1 - i))) & 0xffn));
  function pack(v, out = []) {
    if (v === null || v === undefined) out.push(0xc0);
    else if (typeof v === 'boolean') out.push(v ? 0xc3 : 0xc2);
    else if (typeof v === 'number' || typeof v === 'bigint') {
      if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error('msgpack: non-integer number ' + v);
      const n = BigInt(v);
      if (n < 0n) throw new Error('msgpack: negative int ' + v);
      if (n < 128n) out.push(Number(n));
      else if (n < 256n) out.push(0xcc, Number(n));
      else if (n < 65536n) out.push(0xcd, ...be(n, 2));
      else if (n < 2n ** 32n) out.push(0xce, ...be(n, 4));
      else out.push(0xcf, ...be(n, 8));
    } else if (typeof v === 'string') {
      const b = E.toUtf8Bytes(v),
        n = b.length;
      if (n < 32) out.push(0xa0 | n);
      else if (n < 256) out.push(0xd9, n);
      else if (n < 65536) out.push(0xda, ...be(n, 2));
      else out.push(0xdb, ...be(n, 4));
      out.push(...b);
    } else if (Array.isArray(v)) {
      out.push(...(v.length < 16 ? [0x90 | v.length] : [0xdc, ...be(v.length, 2)]));
      v.forEach((x) => pack(x, out));
    } else {
      const ks = Object.keys(v);
      out.push(...(ks.length < 16 ? [0x80 | ks.length] : [0xde, ...be(ks.length, 2)]));
      for (const k of ks) {
        pack(k, out);
        pack(v[k], out);
      }
    }
    return out;
  }

  // L1 action hash: msgpack(action) ‖ nonce(8B) ‖ vault flag(+addr) ‖ [0x00 ‖ expiresAfter(8B)]
  function actionHash(action, vault, nonce, expiresAfter) {
    const b = [...pack(action), ...be(nonce, 8)];
    if (vault) b.push(1, ...E.getBytes(vault));
    else b.push(0);
    if (expiresAfter != null) b.push(0, ...be(expiresAfter, 8));
    return E.keccak256(Uint8Array.from(b));
  }
  const split = (sig) => {
    const s = E.Signature.from(sig);
    return { r: s.r, s: s.s, v: s.v };
  };

  // L1 actions (order, cancel, updateLeverage…) are signed by the local agent key as a "phantom agent".
  async function signL1(wallet, action, nonce, vault = null, mainnet = HL.mainnet) {
    const sig = await wallet.signTypedData(
      { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: E.ZeroAddress },
      {
        Agent: [
          { name: 'source', type: 'string' },
          { name: 'connectionId', type: 'bytes32' },
        ],
      },
      { source: mainnet ? 'a' : 'b', connectionId: actionHash(action, vault, nonce, null) },
    );
    return split(sig);
  }

  // User-signed actions (approveAgent, approveBuilderFee…) are signed by the user's own wallet over EIP-712.
  // signatureChainId may be any chain id; we use the wallet's current one so the wallet doesn't ask to switch.
  const USER = {
    approveAgent: [
      'HyperliquidTransaction:ApproveAgent',
      [
        ['hyperliquidChain', 'string'],
        ['agentAddress', 'address'],
        ['agentName', 'string'],
        ['nonce', 'uint64'],
      ],
    ],
    approveBuilderFee: [
      'HyperliquidTransaction:ApproveBuilderFee',
      [
        ['hyperliquidChain', 'string'],
        ['maxFeeRate', 'string'],
        ['builder', 'address'],
        ['nonce', 'uint64'],
      ],
    ],
    sendAsset: [
      'HyperliquidTransaction:SendAsset',
      [
        ['hyperliquidChain', 'string'],
        ['destination', 'string'],
        ['sourceDex', 'string'],
        ['destinationDex', 'string'],
        ['token', 'string'],
        ['amount', 'string'],
        ['fromSubAccount', 'string'],
        ['nonce', 'uint64'],
      ],
    ],
    withdraw3: [
      'HyperliquidTransaction:Withdraw',
      [
        ['hyperliquidChain', 'string'],
        ['destination', 'string'],
        ['amount', 'string'],
        ['time', 'uint64'],
      ],
    ],
    usdSend: [
      'HyperliquidTransaction:UsdSend',
      [
        ['hyperliquidChain', 'string'],
        ['destination', 'string'],
        ['amount', 'string'],
        ['time', 'uint64'],
      ],
    ],
  };
  function userTypedData(action, chainId) {
    const [primaryType, fields] = USER[action.type];
    return {
      domain: { name: 'HyperliquidSignTransaction', version: '1', chainId, verifyingContract: E.ZeroAddress },
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        [primaryType]: fields.map(([name, type]) => ({ name, type })),
      },
      primaryType,
      message: Object.fromEntries(fields.map(([k]) => [k, action[k]])),
    };
  }
  // The digest by hand: ethers' typed-data encoder rejects ':' in type names, which HL's types use.
  function userDigest(td) {
    const enc = (type, v) =>
      type === 'string'
        ? E.keccak256(E.toUtf8Bytes(v))
        : type === 'address'
          ? E.zeroPadValue(E.getAddress(v), 32)
          : E.toBeHex(BigInt(v), 32);
    const struct = (name, fields, val) =>
      E.keccak256(
        E.concat([
          E.keccak256(E.toUtf8Bytes(`${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`)),
          ...fields.map((f) => enc(f.type, val[f.name])),
        ]),
      );
    return E.keccak256(
      E.concat([
        '0x1901',
        struct('EIP712Domain', td.types.EIP712Domain, td.domain),
        struct(td.primaryType, td.types[td.primaryType], td.message),
      ]),
    );
  }
  // Wallet path (MetaMask & co.): adds signatureChainId + hyperliquidChain to the action, as the SDK does, and asks the wallet to sign.
  async function signUser(provider, user, action) {
    const chainId = Number(await provider.request({ method: 'eth_chainId' }));
    action.signatureChainId = '0x' + chainId.toString(16);
    action.hyperliquidChain = HL.mainnet ? 'Mainnet' : 'Testnet';
    const sig = await provider.request({
      method: 'eth_signTypedData_v4',
      params: [
        user,
        JSON.stringify(userTypedData(action, chainId), (k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      ],
    });
    return split(sig);
  }

  // ---------- number formats ----------
  // float_to_wire: 8 decimals max, no trailing zeros, "-0" → "0"
  function wire(x) {
    const s = Number(x).toFixed(8);
    if (Math.abs(+s - x) >= 1e-12) throw new Error('wire: precision loss for ' + x);
    const t = s.replace(/\.?0+$/, '');
    return t === '-0' || t === '' ? '0' : t;
  }
  // prices: ≤5 significant figures and ≤ (6 − szDecimals) decimals for perps; integers always allowed
  const pxWire = (px, szDecimals) =>
    wire(Number.isInteger(px) ? px : +(+(+px).toPrecision(5)).toFixed(Math.max(0, 6 - szDecimals)));
  // sizes: rounded DOWN to szDecimals so we never order more than asked
  const szWire = (sz, szDecimals) => wire(Math.floor(sz * 10 ** szDecimals + 1e-9) / 10 ** szDecimals);

  // ---------- REST ----------
  // Leave headroom for the exchange UI and signed actions on the same IP. Only
  // timestamps and weights are shared across tabs, never requests or account data.
  const budgetKey = 'vess-hl-reads-v1';
  let localBudget = { until: 0, reads: [] };
  function updateBudget(weight, pause = 0) {
    const update = () => {
      const now = Date.now();
      let state = localBudget;
      try {
        const saved = JSON.parse(root.localStorage.getItem(budgetKey));
        if (Array.isArray(saved?.reads) && Number.isFinite(saved.until)) state = saved;
      } catch {
        /* Storage can be disabled. */
      }
      state.reads = state.reads.filter((r) => r?.[0] > now - 60000 && r[0] <= now && Number.isFinite(r[1]));
      if (pause) state.until = Math.max(state.until, pause);
      if (weight && (state.until > now || state.reads.reduce((sum, r) => sum + r[1], weight) > 480))
        throw Error('Hyperliquid data refresh paused. Retrying shortly.');
      if (weight) state.reads.push([now, weight]);
      localBudget = state;
      try {
        root.localStorage.setItem(budgetKey, JSON.stringify(state));
      } catch {
        /* Use memory. */
      }
    };
    return root.navigator?.locks ? root.navigator.locks.request(budgetKey, update) : update();
  }
  function readWeight(type) {
    if (
      [
        'l2Book',
        'clearinghouseState',
        'spotClearinghouseState',
        'allMids',
        'orderStatus',
        'exchangeStatus',
      ].includes(type)
    )
      return 2;
    if (type === 'userFills' || type === 'userNonFundingLedgerUpdates') return 120; // up to 2000 rows
    if (type === 'candleSnapshot') return 26; // 300 bars plus current
    return 20;
  }
  async function post(path, body, signal) {
    if (path === '/info') await updateBudget(readWeight(body.type));
    const r = await fetch(HL.api + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (r.status === 429) {
      const retry = r.headers.get('retry-after');
      await updateBudget(
        0,
        Number(retry) > 0 ? Date.now() + Number(retry) * 1000 : Date.parse(retry) || Date.now() + 60000,
      );
    }
    if (path === '/info' && !r.ok) throw new Error(`Hyperliquid data unavailable (HTTP ${r.status})`);
    const t = await r.text();
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      throw new Error(`Hyperliquid ${r.status}: ${t.slice(0, 160)}`);
    }
    return j;
  }
  const info = (body, signal) => post('/info', body, signal);
  // exchange: throws with Hyperliquid's own message on any rejection, including per-order errors
  async function exchange(action, nonce, signature) {
    const j = await post('/exchange', { action, nonce, signature, vaultAddress: null });
    if (j.status !== 'ok')
      throw Object.assign(
        new Error(typeof j.response === 'string' ? j.response : JSON.stringify(j.response || j)),
        { rejected: j.status === 'err' },
      );
    const bad = j.response?.data?.statuses?.find((s) => s.error);
    if (bad) throw new Error(bad.error);
    return j.response;
  }

  Object.assign(HL, {
    pack,
    actionHash,
    signL1,
    userTypedData,
    userDigest,
    signUser,
    wire,
    pxWire,
    szWire,
    info,
    exchange,
  });

  return HL;
})(window);

export { HL };
