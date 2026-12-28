# Privacy mode in Vess

## What the switch changes

The switch starts a new browser document. In privacy mode Vess skips the public trading controllers, third-party fonts, saved-wallet restoration, portfolio scans, automatic market feeds, public order history and public session keys. Switching modes does not erase public history, revoke a delegation, cancel orders, or remove an extension's permissions. Reloading keeps privacy mode on. Leaving requires confirmation and resumes normal reconnection. An already-private tab stays private when another tab opts out.

There is no private fallback to a public router. Visiting a section in private mode makes no wallet requests. Explicit data reads expose the requesting IP to the RPC or venue. Venue links open without a referrer, query parameters containing user data, or a wallet session from Vess. The other site may recognize its own users. The browser, extension, RPC and providers have their own visibility and retention policies.

## Execution and coverage

| Area | Available inside Vess | Boundaries and next integration work |
| --- | --- | --- |
| Swap and bridge | [Bungee Incognito via Socket V3](https://docs.socket.tech/about/features/incognito) with an exact ERC-20 transfer to a quoted deposit address. Both [same-chain and cross-chain quotes](https://docs.socket.tech/api-reference/swap/get-quotes) are supported. | The first eligible ChangeNOW or Houdini route is shown for review. Socket receives both addresses, the tokens, the amount and IP. Intermediaries handle funds and can screen or delay them. |
| Swap and bridge | [NEAR Confidential Intents](https://docs.agentsonintents.com/integration/distribution-channels/1click-api/quickstart/confidential-swaps) using an external deposit and destination. | Requires authenticated access. Vess and NEAR receive both addresses and amount. The UI requires the response to confirm advanced confidentiality. No downgrade. |
| Bitcoin credit and swaps | Vess hosts a pinned copy of [Tacit](https://github.com/z0r0z/tacit) in a separate signing origin. Use Credit → Open Tacit Borrow for BTC locks, cBTC minting, cUSD borrowing and repayment. Open Tacit swaps from Swap & Bridge. | Requires the wallet deployment below. The identity signature controls funds. Ethereum bonds and external transfers are public. New TAC collateral loans are paused. |
| Credit or Swap & Bridge → RAILGUN | Use [RAILGUN](https://docs.railgun.org/developer-guide) to shield supported ERC-20s on five networks into a 0zk address you control. Vess verifies the pool implementation, the fee and the receipt. | Requires an existing backed-up RAILGUN wallet for spending and withdrawals. No debt, loan migration or shared-adapter approvals. |
| Repay, leverage, PT loops, fixed rates and previous positions | Public execution disabled. | Existing loans are tied to their owners. An EIP-7702 batch still uses the same public address. A move into shielded credit needs a position-specific migration, repayment and recovery design. Monitor existing loans in the public terminal. |
| Perps · Paradex | [Paradex sessions](https://docs.paradex.trade/api/session-keys) for existing, funded EVM-owned accounts with session access. One wallet signature grants 15 minutes of trading. The SDK generates an in-memory key. | The venue sees wallet and order data. Sessions cannot withdraw. Trading has no session loss cap. Revoke explicitly to end the grant early. Leaving Perps discards the local key. Open orders and positions remain active. |
| Perps · NEAR Intents + Hyperliquid | [NEAR confidential funding](https://docs.agentsonintents.com/integration/distribution-channels/1click-api/hyperliquid) to a separate user-controlled Hyperliquid perps address. The only added destination is HyperCore USDC (8 decimals). | Vess and NEAR see both addresses. Requires advanced access and a matching confidential quote. The [near.com](https://perps.near.com/) account is separate. Orders go directly to Hyperliquid with a wallet signature per action. Positions are public. Use a dedicated wallet that supports EIP-712 signing with domain chain ID 1337. |
| Spot · Paradex | Swap & Bridge → Trade spot on Paradex for [USDC-settled](https://docs.paradex.trade/trading/spot-trading/quoting-settlement) limit buys and sells. View token balances and cancel orders. | Requires an eligible funded Paradex account. Spot trades change the assets in that account. |
| Options · Paradex | Load [dated calls and puts](https://docs.paradex.trade/trading/dated-options/overview) by underlying, expiry and strike. Review and submit limit orders, inspect positions and cancel open orders. | Same session requirements as perps. These are European options settled in USDC. A displayed mark does not guarantee an executable quote. Selling can create margin obligations. |
| Credit · Alpend | [Canton lending and borrowing](https://docs.alpend.com/) through the embedded Alpend app. | Requires an approved Loop wallet. An EVM connection does not grant access. |
| Swap & Bridge | [Tacit Starfish](https://tacit.finance/starfish/) beta for deposits, private transfers and withdrawals in the isolated signing app. | Starfish deposits and exits are visible on Ethereum. The public TAC/ETH farm is excluded. Privacy Pools has no signing flow here. |
| Transfers | Embedded [Privacy Cash](https://www.privacycash.org/), [Hinkal](https://app.hinkal.pro/) and [Umbra Cash](https://app.umbra.cash/). | Each provider handles its own wallet and recovery. Umbra Cash uses stealth addresses and exposes amounts. It is separate from the Solana Umbra Privacy listings. |
| Home | No automatic private or public portfolio. | A combined dashboard queried by public wallet address would relink accounts. Aggregate locally only after each venue has an independent read permission. |

### DefiLlama coverage

Choose **Load DefiLlama protocols** in private Home. The backend reads the [protocol feed](https://api.llama.fi/protocols) without wallet information. It caches the sanitized list for 15 minutes and can serve a stale copy for up to an hour from the last successful fetch. Vess only uses names, identifiers, categories, chains and TVL. The feed cannot supply an iframe URL, a contract or a signing payload.

The 24 December 2026 snapshot contained 59 [Privacy](https://defillama.com/protocols/privacy) entries including versions, plus 12 related listings from other categories. The table below groups all 71 by the strongest action exposed. Counts change as the feed changes. A listing is not a security review or evidence that a service is active.

| Access | Listings | Scope |
| --- | --- | --- |
| Vess ticket or isolated Tacit app (9) | Paradex Spot, Paradex Options, Paradex Perps, Tacit, NEAR Intents, Bungee DEX, Bungee Bridge Aggregator, RAILGUN, Zama | Only the specific routes described above and below. Availability depends on credentials, deployment and wallet support. |
| Embedded provider (3) | Alpend, Hinkal, Privacy Cash | Permission and wallet prompts come from the provider. |
| Read only (4) | Privacy Pools V2, Renegade, Namada Shielded Pools, Penumbra Dex | Network or market checks only. |
| Data only, related markets (3) | Grvt Perps, Hibachi, Silentswap | No integrated private execution or verified signing path for these products. |
| Data only, Privacy (52) | 0x0.ai, Arcium, Aztec Connect, Common, DARKPOOL, Encoins, FOOM Cash, Garble.Money, Ghost Protocol, Gloam, HOPR, Lincoln Protocol, Mixoor, Murk Finance, Nata Network, Nocturne, Nullark, Nullmask, Nullroot Protocol, Offshore Cash, Payy, Privacy Boost, Privacy Pools V1, PrivCash, ShadeCash, Sherpa Cash, Sherwood, Silent Protocol, Solflare Private Mode, Spiral Fi Mixer, SplitSwap, Status, STELX, STRK20, Tessel, The Interfold, Tonic Cash, Tonnel Network, Tornado Cash, Typhoon Cash, Umbra Privacy V1, Umbra Privacy V2, Veil, Veil Cash, Voidify, Vortexo, Zapfi, zERC20, Zipcoin, zk.money, zkAPI, zkBob | No wallet connection or transaction entry point for these listings. |

Provider panels use a fixed origin, no referrer and a sandbox permitting scripts, same-origin storage and forms. For deployments with a content security policy, allow only the configured Tacit signing origin and `https://app.alpend.com`, `https://app.hinkal.pro`, `https://www.privacycash.org`, `https://app.umbra.cash`, `https://stakerail.fi`, `https://ppoi.info`, `https://tokenshielder.com`, `https://railgun.org` and `https://assets.railgun.org` in `frame-src`. Loading a panel exposes the user's IP to that provider. Vess passes no wallet session or signing bridge. The provider may recognize its users. Some wallets, browsers and provider policies block framed access. Confirm transaction status with the provider before retrying.

A provider app that blocks framing needs its own integration. For example, [Privacy Pools V2](https://docs.privacypools.com/guides/integration-architecture) requires a recovery and proof workflow beyond the existing asset lookup. Public routes are never substituted.

### Private Credit

Private Credit opens Tacit borrowing by default. Choose Zama to shield Ethereum USDT, RAILGUN to shield supported ERC-20s on five networks, Hinkal to open the shielded account app, or Alpend to lend and borrow on Canton. Only Tacit and Alpend offer loans here. Wallet and provider requests require user action. Protocol icons are local copies from [DefiLlama](https://api.llama.fi/protocols). Private Yield links now open Credit. Public Yield is unchanged.

**Tacit setup**

Run `npm run tacit` to prepare the local signing app, including when upgrading to the Starfish build. If `npm run dev` is already running, Vite restarts when the app is ready. The preparation script verifies the archive checksum, retains the MIT license and prepares an isolated static wallet. For offline builds set `TACIT_ARCHIVE` to the local copy of the pinned tarball. The development terminal runs on port 5173 and the wallet on 5195. Keep both on loopback. The wallet loads only after the user chooses **Load Tacit wallet**.

For production, build with `VESS_TERMINAL_ORIGIN=https://terminal.example.com npm run tacit`. Serve the printed directory on a dedicated HTTPS origin without analytics, shared cookies or other applications. Apply the generated `_headers` rules, including the exact terminal origin in `frame-ancestors`. Allow that signing origin in the terminal's `frame-src`. Build the terminal with `VITE_TACIT_ORIGIN=https://wallet.example.com npm run build`. Replace both example origins. Missing or same-origin configuration disables the launch. Verify browser storage isolation, wallet injection and provider access on the deployed domains before enabling deposits.

The signing app receives the identity signature directly. The parent accepts only a ready signal from the selected frame and origin. Wallet extensions can block framed requests. Tacit seals its tab session using IndexedDB and Web Crypto. Lock the wallet before leaving and keep recovery material safe. A first unlock may require two matching signatures. Review the route and the visibility of public deposits, swaps, collateral bonds and exits. Never send a signature or secret to support.

### Credit or Swap & Bridge → RAILGUN shielding

Enter your own backed-up 0zk address. The worker encrypts the note locally with a random shield key. Keep the recipient wallet for recovery. The source address and amount appear on the selected network. A fresh allowance requires an exact approval and a separate shield. Check both receipts. If you stop after approving, revoke the allowance. Vess rejects unexpected implementations, fees above 0.25% and partial allowances. [Proof checks](https://docs.railgun.org/wiki/assurance/private-proofs-of-innocence) can delay spending.

Open **Privacy → Credit → RAILGUN** or `#credit/railgun`. The Swap & Bridge shortcut opens the same shield form. Supported ERC-20s are listed below. Wrapped assets must already be wrapped. Check that the receiving wallet supports both the network and the asset.

| Network | Tokens | Local fork test |
| --- | --- | --- |
| Arbitrum | USDC, USDT0, WETH | USDC |
| Ethereum | USDC, USDT, DAI, WETH | WETH |
| Polygon | USDC, WPOL, WETH | WPOL |
| BNB Chain | USDC, USDT, WBNB | WBNB |
| Base | USDC, WETH | WETH |

**Receive** validates the format and network of a public address locally. It cannot verify ownership. **Activity** exports confirmed shields recorded on this Credit screen, including the protocol fee. Records stay in memory and disappear on leaving the panel. A full tax export, wallet creation, viewing keys, private balance sync, proof generation, private sends, swaps and withdrawals still require an [independent wallet](https://railgun.org/#wallets). Anon and Faceless block embedding, so they open separately without a referrer. Keep recovery phrases and [viewing keys](https://docs.railgun.org/wiki/learn/wallets-and-keys) out of Vess.

**Stake** loads [StakeRAIL](https://stakerail.fi/) for public staking, rewards, proposals and estimates. **Proofs** loads [PPOI](https://ppoi.info/) for transaction and flagged shield checks. **Protocol** lists pool and governance token addresses and offers the metrics and audit panels. **More tokens** opens [TokenShielder](https://tokenshielder.com/) in an independent panel. Its transactions do not use Vess's token checks. All provider panels require consent before loading.

Run `node tests/tacit.wallet.mjs` after preparing Tacit with ports 5173 and 5195 free. This uses a disposable wallet and blocks external HTTP. For RAILGUN, build with `npm run build` and run `node tests/railgun.fork.mjs` with Anvil installed. Default is Arbitrum. Set `RAIL_CHAIN_ID` to 1, 137, 56, 8453 or 42161 and optionally set `RAIL_FORK_URL` to a matching RPC. These tests check approval, shield event, debit, allowance and CSV on disposable forks. They do not test spending, real staking or recovery.

### Private Perps, Options and Spot

Selecting or switching venues loads prices, candles and depth from that venue without a wallet. Opening any trading section alone makes no market requests. Changing markets or chart intervals requests fresh data from the selected venue. Prices and depth are snapshots. Use **Refresh prices** for updates. Clicking a price in the order book fills the limit price. Account data has a separate refresh button. Review the side, limit price, size and reduce-only setting before confirming. Limit orders can execute immediately or rest until cancelled. Vess uses current margin settings. Recheck open orders and positions after a timeout before attempting another order. Account creation, margin changes and withdrawals remain outside this view.

### Transfer requirements

For Bungee and NEAR, use a distinct receiving address you control. Asset availability depends on the selected provider. Vess pins contracts and decimals for USDC, USDT, DAI and WETH on Ethereum, USDC, USDT0 and WETH on Arbitrum, and USDC and WETH on Base. Keep the source chain's native gas token available. A wallet may also request connection or network change approval.

Vess validates the quote, constructs an exact transfer locally and never executes arbitrary provider calldata. The deposit address comes from the provider. A matching API response cannot prove future delivery. Deposits and payouts remain public and can be correlated by time or amount. Save the tracking ID and source hash before closing or reloading. Status comes from the provider. Check the actual destination balance before retrying. Vess never resubmits automatically.

### Deployment and validation

1. No key is needed for the Socket public endpoint. Keep API request bodies, private status responses and quote URLs out of analytics, reverse proxy logs, persistent storage and shared caches.
2. Configure the [1Click partner JWT](https://docs.agentsonintents.com/integration/distribution-channels/1click-api/authentication) in the backend's `server/.env` as `NEAR_INTENTS_JWT`. Restart the API. Confirm the credential has confidential access. Never place it in a Vite variable. The readiness endpoint checks configuration only. Verify authenticated response fields and settlement with the provider before production rollout.
3. Run `npm test` here and `npm run typecheck && npm test` in the backend's server directory. The wallet sends and authenticated routes in automated tests use fixtures. Verify each supported chain and provider independently before increasing limits or expanding the asset list.

## Additional providers

| Location | Integration | Execution boundary |
| --- | --- | --- |
| Credit or Swap & Bridge → Zama | Shield Ethereum USDT into [cUSDT](https://www.zama.org/confidential-tokens/cusdt) at the same address. Vess verifies the implementation, underlying asset, rate, capacity, pause status, eligibility, balance and approval before review and again before sending. | The approval and wrap are public. The resulting amounts are encrypted. Vess asks for an exact allowance and atomic execution when approval is needed. A changed wrapper or wallet stops the request. Unshield in Zama. |
| Swap & Bridge → Privacy Pools | Check [relayer assets](https://docs.privacypools.com/deployments/mainnet). | Verify support and recovery requirements with the provider. |
| Swap & Bridge → Aztec | Verify the [Alpha](https://docs.aztec.network/networks) Ethereum rollup address and read the L2 height. | Continue with [Shield](https://aztec.network/projects/shield). Ethereum deposits and exits are public. |
| Swap & Bridge → Namada | Match direct IBC asset traces to the [mainnet indexer](https://docs.namada.net/networks/services) gas token list. | Verify channel health before transferring in Namadillo. An indexed asset alone does not guarantee an active route. |
| Swap & Bridge → Penumbra | Check the [Osmosis IBC connection](https://github.com/cosmos/chain-registry/blob/master/_IBC/osmosis-penumbra.json), counterparty, last verified block and client status. | Client 07-tendermint-3242 reported expired during verification. The [documented swap app](https://guide.penumbra.zone/usage/web/swap) was unavailable. New transfers are disabled. |
| Swap & Bridge → Renegade | Read the [Arbitrum v2 dark pool](https://docs.renegade.fi/addresses-and-endpoints/v2) pause flag and [token registry](https://github.com/renegade-fi/token-mappings). | Neither a listing nor an unpaused contract guarantees liquidity. [Solver access](https://docs.renegade.fi/integration-quickstart/solver-rfqs) requires credentials. Orders are disabled. |
| Swap & Bridge → Flashbots Protect | Query [Protect status](https://docs.flashbots.net/flashbots-protect/additional-documentation/status-api) by manually entering a transaction hash. Vess sends a POST body to the backend, which reads the fixed Flashbots endpoint and strips transaction metadata. | Both Vess and Flashbots see the hash. Configure Protect in the wallet. Vess never changes RPC settings. Protect limits mempool exposure and preserves no on-chain anonymity after inclusion. |

### Verification

Run `node tests/zama.fork.mjs` with Anvil installed for a disposable Ethereum fork test. The test sets the local USDT balance, checks a changed approval, wraps once and verifies the event, recipient and token debit. Browser tests use mock wallet requests and assert that no background network lookups run in the private views. Keep all private keys, recovery phrases and confidential viewing keys out of Vess.
