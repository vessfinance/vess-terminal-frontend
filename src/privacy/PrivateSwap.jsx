import WalletPicker from './WalletPicker.jsx';
import { useState, useEffect, useRef } from 'react';
import { ethers } from 'ethers';
import { assets, hypercore, quote, status, sendDeposit, read } from './routes.js';

import { previewWrap, sendWrap, wrapStatus, wrapper } from './zama.js';
const label = (asset) => asset.symbol + ' · ' + asset.name;
const display = (amount, asset) => ethers.formatUnits(amount, asset.decimals) + ' ' + asset.symbol;
function Asset({ title, index, change }) {
  return (
    <label>
      {title}
      <select value={index} onChange={(e) => change(Number(e.target.value))}>
        {assets.map((a, i) => (
          <option key={a.assetId} value={i}>
            {label(a)}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function PrivateSwap({ perps = false, zamaOnly = false }) {
  const [via, setVia] = useState(zamaOnly ? 'zama' : perps ? 'near' : 'socket'),
    [source, setSource] = useState(0),
    [target, setTarget] = useState(1);
  const [input, setInput] = useState(''),
    [receiver, setReceiver] = useState('');
  const [wallet, setWallet] = useState(null);
  const [route, setRoute] = useState(null),
    [hash, setHash] = useState(''),
    [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false),
    [sent, setSent] = useState(false),
    [seconds, setSeconds] = useState(0);
  const lock = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!sent) return;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sent]);
  const shield = via === 'zama';
  const from = assets[source],
    to = perps ? hypercore : assets[target];
  useEffect(() => {
    if (!route || sent) return;
    const update = () => setSeconds(Math.max(0, Math.floor((route.until - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [route, sent]);
  async function run(fn, failure) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      await fn();
    } catch (e) {
      setMessage(e.code === 4001 ? 'Cancelled in your wallet.' : failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function connect(provider, name) {
    run(async () => {
      const [account] = await provider.request({ method: 'eth_requestAccounts' });
      setWallet({ provider, name, owner: ethers.getAddress(account) });
    }, 'Could not connect. Check the selected wallet.');
  }
  function reset() {
    if (sent) {
      setWallet(null);

      setReceiver('');
      setInput('');
    }
    setRoute(null);
    setMessage('');
    setSent(false);
    setHash('');
    setSeconds(0);
  }
  async function requestRoute() {
    if (shield) {
      await run(async () => {
        setRoute(await previewWrap(wallet, input));
      }, 'Unable to prepare shielding. Select Ethereum and check USDT funds. New approvals require atomic wallet support or a compatible existing delegation. No transaction was sent.');
      return;
    }
    if (
      !ethers.isAddress(receiver) ||
      receiver.toLowerCase() === wallet.owner.toLowerCase() ||
      receiver === ethers.ZeroAddress
    ) {
      setMessage('Enter a different destination wallet on ' + to.name + '.');
      return;
    }
    if (
      !/^\d+(\.\d+)?$/.test(input) ||
      !(Number(input) > 0) ||
      (input.split('.')[1]?.length || 0) > from.decimals
    ) {
      setMessage('Enter a positive amount with up to ' + from.decimals + ' decimal places.');
      return;
    }
    if (via === 'near' && from === to) {
      setMessage('Choose different assets or networks for NEAR.');
      return;
    }
    await run(async () => {
      if (via === 'near') {
        if ((await read('/api/privacy')).near !== true) {
          setMessage('NEAR confidential access is unavailable on this deployment. No addresses were submitted.');
          return;
        }
      }
      const [active] = await wallet.provider.request({ method: 'eth_accounts' });
      if (active?.toLowerCase() !== wallet.owner.toLowerCase()) {
        setMessage('Your wallet changed. Disconnect and choose the account again.');
        return;
      }
      setRoute(await quote({ via, from, to, owner: wallet.owner, receiver, input }));
    }, 'No verified private quote. Check the amount, network and provider. No public route was requested.');
  }
  async function submit() {
    if (sent || !route) return;
    await run(async () => {
      try {
        const result = shield
          ? await sendWrap(wallet, route, () => {
              if (!active.current) throw Error('Ticket closed');
              setSent(true);
            })
          : await sendDeposit(wallet.provider, route, () => setSent(true));
        setHash(result);
      } catch (e) {
        if (e.code === 4001) setSent(false);
        throw e;
      }
    }, 'Check the network, account and expiry. If you confirmed a transfer, check wallet history before retrying.');
  }
  return (
    <div className={zamaOnly ? 'pc-zama' : 'pv-columns'}>
      <section className="pv-box">
        <h2>
          {sent && busy && !hash
            ? 'Check your wallet'
            : sent
              ? 'Transfer record'
              : route
                ? 'Review transfer'
                : perps
                  ? 'Fund a separate trading wallet'
                  : zamaOnly
                    ? 'Shield USDT'
                    : 'Swap & bridge'}
        </h2>
        {!route ? (
          <fieldset disabled={busy}>
            {perps ? (
              <p>
                NEAR Confidential Intents sends USDC to your Hyperliquid perps balance. Use a different wallet to
                pay. Confirm you can sign Hyperliquid orders with the receiving wallet before you fund it.
              </p>
            ) : (
              !zamaOnly && (
                <label>
                  Provider
                  <select
                    aria-label="Provider"
                    value={via}
                    onChange={(e) => {
                      setVia(e.target.value);
                      setInput('');
                      setReceiver('');
                      setMessage('');
                    }}
                  >
                    <option value="socket">Bungee Incognito · Socket</option>
                    <option value="near">NEAR Confidential Intents</option>
                    <option value="zama">Zama · Shield USDT</option>
                  </select>
                </label>
              )
            )}
            {zamaOnly ? (
              <>
                <label className="pc-amount">
                  You shield
                  <span>
                    <input
                      aria-label="Shield USDT"
                      inputMode="decimal"
                      autoComplete="off"
                      value={input}
                      onChange={(e) => setInput(e.target.value.trim())}
                      placeholder="0.00"
                    />
                    USDT
                  </span>
                </label>
                <div className="pc-amount">
                  You receive
                  <span>
                    <output>{/^\d{1,72}(\.\d{0,6})?$/.test(input) ? input : '0.00'}</output>cUSDT
                  </span>
                </div>
                <p className="pv-note">
                  1 USDT = 1 cUSDT · Gas paid in ETH. Unshielding requires a separate withdrawal in Zama.
                </p>
              </>
            ) : (
              <>
                {perps ? (
                  <Asset title="Pay from" index={source} change={setSource} />
                ) : shield ? (
                  <p>
                    Ethereum · USDT → cUSDT
                    <br />
                    Shield into the same wallet at 1:1. The wrap amount and address are public.
                  </p>
                ) : (
                  <div className="pv-pair">
                    <Asset title="From" index={source} change={setSource} />
                    <Asset title="To" index={target} change={setTarget} />
                  </div>
                )}
                <label>
                  {shield ? 'Shield USDT' : perps ? 'Fund with ' + from.symbol : 'Send ' + from.symbol}
                  <input
                    inputMode="decimal"
                    autoComplete="off"
                    value={input}
                    onChange={(e) => setInput(e.target.value.trim())}
                    placeholder="0.00"
                  />
                </label>
              </>
            )}
            {!shield && (
              <label>
                Receive on {to.name}
                <input
                  autoComplete="off"
                  spellCheck="false"
                  value={receiver}
                  onChange={(e) => setReceiver(e.target.value.trim())}
                  placeholder="Different wallet · 0x…"
                />
              </label>
            )}
            {wallet ? (
              <>
                <div className="pv-note">
                  {shield ? 'Shield to ' : 'Refund to '}
                  {wallet.name}
                  <br />
                  {wallet.owner}{' '}
                  <button
                    className="link"
                    onClick={() => {
                      setWallet(null);

                      setMessage('');
                    }}
                  >
                    Disconnect
                  </button>
                </div>
                <div className="pv-note">
                  {shield
                    ? 'Your wallet RPC checks the wrapper, balance and approval on Ethereum.'
                    : via === 'socket'
                      ? 'Socket will see both addresses and the amount.'
                      : 'Vess and NEAR will see both addresses and the amount.'}
                </div>
                <button className="cta" onClick={requestRoute}>
                  {busy ? 'Checking…' : shield ? 'Review shield' : 'Get private quote'}
                </button>
              </>
            ) : (
              <WalletPicker connect={connect} />
            )}
          </fieldset>
        ) : (
          <>
            <dl>
              {(shield
                ? [
                    ['Network', 'Ethereum'],
                    ['Balance', ethers.formatUnits(route.balance, 6) + ' USDT'],
                    [
                      'Shield',
                      ethers.formatUnits(route.amount, 6) +
                        ' USDT → ' +
                        ethers.formatUnits(route.amount, 6) +
                        ' cUSDT',
                    ],
                    ['Receive in', route.owner],
                    ['cUSDT contract', wrapper],
                    [
                      'Approval',
                      route.calls.length === 1
                        ? 'Exact approval already set'
                        : (route.calls.length === 3 ? 'Reset, then approve ' : 'Approve ') +
                          ethers.formatUnits(route.amount, 6) +
                          ' USDT and wrap atomically',
                    ],
                    [route.direct ? 'Transaction hash' : 'Wallet batch ID', hash],
                  ]
                : [
                    ['Provider', route.name],
                    ['Send on ' + from.name, display(route.amount, from)],
                    ['Estimated on ' + to.name, display(route.amountOut, to)],
                    ['Quoted minimum', display(route.minimum, to)],
                    ['Recipient', route.receiver],
                    ['Refund wallet', route.owner],
                    ['Provider deposit', route.deposit],
                    ['Tracking ID', route.id],
                    ['Source transaction', hash],
                  ]
              )
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
            {sent ? (
              <>
                <p>
                  {shield
                    ? 'Save the wallet reference before leaving. Verify the wrap receipt before retrying.'
                    : 'Save the tracking ID before leaving. This session stores no transfer history. Verify delivery in your destination wallet before sending again.'}
                </p>
                {hash && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      run(
                        async () =>
                          setMessage(
                            shield
                              ? await wrapStatus(wallet.provider, route, hash)
                              : 'Provider status · ' + (await status(route, hash)),
                          ),
                        'Status unavailable. Check your transfer with the provider.',
                      )
                    }
                  >
                    Check status
                  </button>
                )}
              </>
            ) : (
              <>
                <p>
                  {shield
                    ? 'Check the wrapper and exact USDT amount in your wallet. Gas is paid in ETH.'
                    : 'One token transfer plus network gas. Check the deposit address and amount in your wallet. Cancel if the quote expires.'}
                </p>
                <button className="cta" disabled={busy || seconds <= 15} onClick={submit}>
                  {seconds <= 15 ? 'Refresh required' : 'Confirm in wallet · ' + seconds + 's'}
                </button>
              </>
            )}
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                if (!sent || confirm('Clear this local record? Save your tracking ID first.')) reset();
              }}
            >
              {sent ? 'Clear record' : 'Edit transfer'}
            </button>
          </>
        )}
        <div role="status" className="pv-note">
          {message}
        </div>
      </section>
      {zamaOnly ? null : shield ? (
        <aside className="pv-box">
          <h2>Confidential balance</h2>
          <p>
            After wrapping, cUSDT amounts are encrypted. Addresses, approvals and wrapping or unwrapping amounts
            remain visible on Ethereum. Authorized viewers may have access.
          </p>
          <p>
            Use a compatible wallet to view your balance. Unwrapping in Zama requires a separate decryption and
            withdrawal flow.
          </p>
          <a
            className="pv-external"
            href="https://app.zama.org/unshield"
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Unshield in Zama ↗
          </a>
        </aside>
      ) : (
        <aside className="pv-box">
          <h2>What stays visible</h2>
          <p>
            {via === 'socket'
              ? 'Socket receives your IP, amount and both addresses when you request a quote. ChangeNOW or Houdini handles delivery and may screen or delay the transfer.'
              : 'Vess relays your amount and both addresses to NEAR for an advanced confidential quote. Access requires an authenticated Vess deployment.'}
          </p>
          <p>
            Deposits and payouts are public. Reusing a wallet, matching amounts or timing can reveal a connection.
            Your wallet and RPC provider can see the transfer.
          </p>
          <p>
            Use a separate address you control. You rely on the provider to complete delivery or process a refund.
            A transfer cannot be reversed by Vess.
          </p>
        </aside>
      )}
    </div>
  );
}
