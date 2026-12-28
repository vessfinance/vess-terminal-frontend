import { useRef, useState, useEffect } from 'react';
import { ethers } from 'ethers';
import WalletPicker from './WalletPicker.jsx';
import { prepareShield, submitShield, shieldReceipt, railNetworks, poolFees } from './railgun.js';

export default function RailgunShield({ onRecord } = {}) {
  const [network, setNetwork] = useState(railNetworks[0]),
    [token, setToken] = useState(railNetworks[0].tokens[0]);
  const { symbol } = token;
  const [confirmed, setConfirmed] = useState(false);
  const [wallet, setWallet] = useState(null),
    [amount, setAmount] = useState(''),
    [address, setAddress] = useState('');
  const [plan, setPlan] = useState(null),
    [hash, setHash] = useState(''),
    [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function run(action, failure) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      await action();
    } catch (e) {
      setStatus(e?.code === 4001 ? 'Cancelled in your wallet.' : failure);
    } finally {
      setBusy(false);
    }
  }
  function connect(provider) {
    run(async () => {
      const [owner] = await provider.request({ method: 'eth_requestAccounts' });
      setWallet({ provider, owner: ethers.getAddress(owner) });
    }, 'Could not connect to your wallet.');
  }
  function review() {
    run(
      async () => setPlan(await prepareShield(wallet, amount, address, network, token)),
      'Check the 0zk address, ' +
        network.name +
        ' wallet, ' +
        symbol +
        ' balance and allowance. Shielding requires a verified pool and a fee of 0.25% or less.',
    );
  }
  function submit() {
    run(
      async () => {
        let sent = false;
        try {
          const id = await submitShield(wallet, plan, () => {
            if (!active.current) throw Error();
            sent = true;
          });
          setHash(id);
          setStatus('Submitted. Check the receipt before continuing.');
        } catch (e) {
          if (sent && e?.code !== 4001) {
            setHash('unknown');
            setStatus('Submission uncertain. Check wallet history before retrying.');
            return;
          }
          setPlan(null);
          throw e;
        }
      },
      'Review expired, wallet changed or simulation failed. Review again on ' + network.name + '.',
    );
  }
  function receipt() {
    run(async () => {
      const result = await shieldReceipt(wallet, plan, hash);
      if (result === 'pending') return setStatus('Awaiting confirmation.');
      if (result === 'reverted') {
        setPlan(null);
        setHash('');
        return setStatus('Transaction reverted. Check your allowance before retrying.');
      }
      if (!plan.approve) {
        setConfirmed(true);
        onRecord?.(result);
        setStatus('Shield confirmed. Check your RAILGUN wallet.');
        return;
      }
      setHash('');
      setPlan(null);
      setStatus(
        'Approval confirmed. Review the shield. If you stop here, revoke the token approval in your wallet.',
      );
    }, 'Receipt unverified. Check your account, network and wallet history before retrying.');
  }
  return (
    <div className="pv-box">
      <h2>Shield {symbol}</h2>
      <p className="pv-note">
        Your sending address and amount are public. Use a backed-up RAILGUN wallet you control. You need it to
        spend or withdraw.
      </p>
      <fieldset disabled={busy}>
        {wallet && <p>{wallet.owner}</p>}
        {!plan ? (
          <>
            <div className="pv-pair">
              <label>
                Network
                <select
                  aria-label="Network"
                  value={network.chainId}
                  onChange={(e) => {
                    const next = railNetworks.find((n) => n.chainId === Number(e.target.value));
                    setNetwork(next);
                    setToken(next.tokens[0]);
                    setAmount('');
                    setStatus('');
                    setWallet(null);
                  }}
                >
                  {railNetworks.map((n) => (
                    <option key={n.chainId} value={n.chainId}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Token
                <select
                  aria-label="Token"
                  value={symbol}
                  onChange={(e) => {
                    setToken(network.tokens.find((t) => t.symbol === e.target.value));
                    setAmount('');
                    setStatus('');
                  }}
                >
                  {network.tokens.map((t) => (
                    <option key={t.symbol}>{t.symbol}</option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              {symbol} on {network.name}
              <input
                placeholder="0.00"
                value={amount}
                inputMode="decimal"
                onChange={(e) => setAmount(e.target.value.trim())}
              />
            </label>
            <label>
              Your RAILGUN address
              <input
                autoComplete="off"
                spellCheck="false"
                value={address}
                placeholder="0zk1…"
                onChange={(e) => setAddress(e.target.value.trim())}
              />
            </label>
            {!wallet ? (
              <WalletPicker connect={connect} />
            ) : (
              <>
                <button
                  className="link"
                  onClick={() =>
                    run(
                      async () => {
                        if (Number(await wallet.provider.request({ method: 'eth_chainId' })) !== network.chainId)
                          await wallet.provider.request({
                            method: 'wallet_switchEthereumChain',
                            params: [{ chainId: ethers.toQuantity(network.chainId) }],
                          });
                        if (Number(await wallet.provider.request({ method: 'eth_chainId' })) !== network.chainId)
                          throw Error();
                        setStatus('Connected to ' + network.name + '.');
                      },
                      'Choose ' + network.name + ' in your wallet.',
                    )
                  }
                >
                  Switch wallet to {network.name}
                </button>
                <button className="cta" disabled={!address || !amount} onClick={review}>
                  Review shield
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <p>
              To <strong>{plan.address}</strong>
            </p>
            <p>
              {network.name} · {symbol} · {token.address}
            </p>
            <p>Pool · {network.pool}</p>
            <p>
              Wallet balance · {ethers.formatUnits(plan.balance, token.decimals)} {symbol}
            </p>
            <p>
              {amount} {symbol} · {ethers.formatUnits(plan.fee, 2)}% shield fee plus gas
            </p>
            {plan.approve && (
              <p>Approve only this amount. Shielding requires a second confirmation after approval.</p>
            )}
            {hash ? (
              <>
                {hash !== 'unknown' && (
                  <>
                    <p>{hash}</p>
                    {confirmed ? (
                      <button
                        className="btn"
                        onClick={() => {
                          setConfirmed(false);
                          setPlan(null);
                          setAmount('');
                          setAddress('');
                          setHash('');
                          setStatus('');
                        }}
                      >
                        New shield
                      </button>
                    ) : (
                      <button className="btn" onClick={receipt}>
                        Check receipt
                      </button>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <button className="cta" onClick={submit}>
                  {plan.approve ? 'Approve ' + amount + ' ' + symbol : 'Confirm shield'}
                </button>
                <button className="btn" onClick={() => setPlan(null)}>
                  Edit
                </button>
              </>
            )}
          </>
        )}
        {!plan && (
          <button
            type="button"
            className="link"
            onClick={() =>
              run(async () => setStatus(await poolFees(network)), 'Fees unavailable. No transaction was sent.')
            }
          >
            Read {network.name} fees
          </button>
        )}
      </fieldset>
      <div role="status" className="pv-note">
        {busy ? 'Checking…' : status}
      </div>
    </div>
  );
}
