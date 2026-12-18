import { ethers } from 'ethers';
import { venueFetch } from './runtime.js';

// Rysk V12 taker API. Each RFQ has its own socket and can be confirmed only once.
// https://github.com/rysk-finance/sdks/blob/main/docs/v12.md
const Rysk = (() => {
  // https://docs.rysk.finance/resources/important-contracts
  const chains = {
    1: {
      pool: '0x684404f2aebad87a6803f13741b1d638bfe2c671',
      processor: '0x7a3ddeac7a0ae6dfa9391c764499a3564f3c2aad',
    },
    999: {
      pool: '0x24a44f1dc25540c62c1196ffc297dfc951c91ab4',
      processor: '0x8c8bcb6d2c0e31c5789253ecc8431ca6209b4e35',
    },
  };
  const types = {
    Confirmation: [
      ['maker', 'address'],
      ['assetAddress', 'address'],
      ['chainId', 'uint256'],
      ['expiry', 'uint64'],
      ['isPut', 'bool'],
      ['nonce', 'uint64'],
      ['price', 'uint256'],
      ['quantity', 'uint256'],
      ['quoteNonce', 'uint64'],
      ['quoteSignature', 'bytes'],
      ['strike', 'uint256'],
      ['taker', 'address'],
      ['isTakerBuy', 'bool'],
      ['usd', 'address'],
      ['collateralAsset', 'address'],
      ['collateralAmount', 'uint256'],
      ['gasFee', 'uint256'],
    ].map(([name, type]) => ({ name, type })),
  };

  // Quantity and price use 18 decimals, strike uses 8, settlement uses 6.
  function order(m, quantity, strike, taker) {
    const isPut = m.type === 'put';
    if (!chains[m.chainId] || m.expiry * 1000 <= Date.now()) throw Error('Market unavailable.');
    if (quantity <= 0n || quantity % BigInt(m.minTradeSize) || quantity > BigInt(m.maxTradeSize)) {
      throw Error('Use a multiple of the minimum size within the displayed range.');
    }
    const divisor = isPut ? 10n ** 20n : 10n ** BigInt(18 - m.decimals);
    const value = isPut ? quantity * strike : quantity;
    if (value <= 0n || value % divisor) throw Error('Size cannot be settled in whole collateral units.');
    return {
      request: {
        asset: m.assetAddress,
        assetName: m.asset,
        chainId: m.chainId,
        expiry: m.expiry,
        isPut,
        quantity: String(quantity),
        strike: String(strike),
        taker,
        usd: m.usd,
        collateralAsset: m.collateralAsset,
      },
      amount: value / divisor,
      pool: chains[m.chainId].pool,
    };
  }

  function confirmation({ request: r, amount }, q) {
    const matches = (address, expected) =>
      typeof address === 'string' && address.toLowerCase() === expected.toLowerCase();
    if (
      !q ||
      !matches(q.assetAddress, r.asset) ||
      !matches(q.usd, r.usd) ||
      !matches(q.collateralAsset, r.collateralAsset) ||
      q.chainId !== r.chainId ||
      q.expiry !== r.expiry ||
      q.isPut !== r.isPut ||
      q.isTakerBuy !== false ||
      q.quantity !== r.quantity ||
      q.strike !== r.strike ||
      !/^0x[\da-f]{40}$/i.test(q.maker) ||
      !/^0x([\da-f]{2})+$/i.test(q.signature) ||
      !/^[1-9]\d{0,77}$/.test(q.price) ||
      typeof q.price !== 'string' ||
      typeof q.nonce !== 'string' ||
      !/^\d{1,20}$/.test(q.nonce) ||
      BigInt(q.nonce) >= 2n ** 64n ||
      !Number.isSafeInteger(q.validUntil)
    )
      throw Error('Rysk returned an invalid or mismatched quote.');
    const validUntil = q.validUntil;
    if (validUntil * 1000 <= Date.now()) throw Error('Quote expired. Request a new one.');
    return {
      maker: q.maker,
      assetAddress: r.asset,
      chainId: r.chainId,
      expiry: r.expiry,
      isPut: r.isPut,
      nonce: String(new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0)),
      price: q.price,
      quantity: r.quantity,
      quoteNonce: q.nonce,
      quoteSignature: q.signature,
      strike: r.strike,
      taker: r.taker,
      isTakerBuy: false,
      usd: r.usd,
      collateralAsset: r.collateralAsset,
      collateralAmount: String(amount),
      quoteValidUntil: validUntil,
      validUntil,
    };
  }

  async function review(order, quote) {
    const terms = confirmation(order, quote);
    const response = await venueFetch('https://v12.rysk.finance/api/gas', {
      method: 'POST',
      body: JSON.stringify(terms),
      signal: AbortSignal.timeout(10000),
    });
    // The gas endpoint echoes order fields. Never accept changes to what the wallet signs.
    const result = await response.json();
    if (!response.ok) throw Error(result.message || 'Rysk could not estimate the gas fee.');
    const gasFee = result.gasFee;
    if (typeof gasFee !== 'string' || !/^\d{1,78}$/.test(gasFee)) throw Error('Missing Rysk gas estimate.');
    const premium = (BigInt(terms.quantity) * BigInt(terms.price)) / 10n ** 30n;
    const net = premium - BigInt(gasFee);
    if (net <= 0n) throw Error('Gas would consume the entire premium.');
    return { terms: { ...terms, gasFee }, premium, net };
  }

  async function sign(signer, terms, isEIP1271) {
    const { chainId, taker, validUntil, quoteValidUntil, ...fields } = terms;
    const domain = { name: 'rysk', version: '0.0.0', chainId, verifyingContract: chains[chainId].processor };
    // Both validity timestamps travel over the wire only, outside the Confirmation struct.
    const message = { ...fields, chainId, taker };
    let signature = await signer.signTypedData(domain, types, message);
    if (!isEIP1271) {
      signature = ethers.Signature.from(signature).serialized;
      if (ethers.verifyTypedData(domain, types, message, signature).toLowerCase() !== taker.toLowerCase()) {
        throw Error('Signature does not match the connected account.');
      }
    }
    return { ...terms, isEIP1271, signature };
  }

  function rpc(socket, method, params) {
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearTimeout(timeout);
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        if (error) reject(error);
        else resolve(value);
      };
      const failed = () => finish(Error('Rysk connection interrupted.'));
      const timeout = setTimeout(failed, method === 'confirm' ? 60000 : 15000);
      const send = () => {
        try {
          socket.send(JSON.stringify({ jsonrpc: '2.0', method, id: method, params }));
        } catch {
          failed();
        }
      };
      socket.onerror = socket.onclose = failed;
      socket.onmessage = (event) => {
        let reply;
        try {
          reply = JSON.parse(event.data);
        } catch {
          return;
        }
        if (reply.id !== method) return;
        if (reply.error) {
          const error = Error(reply.error.message || 'Order rejected by Rysk.');
          error.rejected = true;
          finish(error);
        } else if (method === 'confirm' && !/^0x[\da-f]{64}$/i.test(reply.result)) failed();
        else finish(null, reply.result);
      };
      if (socket.readyState === WebSocket.OPEN) send();
      else if (socket.readyState === WebSocket.CONNECTING) socket.onopen = send;
      else failed();
    });
  }
  return { order, review, sign, rpc };
})();

export { Rysk };
