# Vess terminal

Standalone React frontend for the Vess terminal. Home, Credit, Perps, Options and Swap & Bridge use the same market feeds, wallet connections and transaction logic as the existing application. Yield displays Lockstep vaults and funding markets.

## Local use

Use Node 22.12 or newer. The default API address is `http://127.0.0.1:3000`. Start the existing Vess server separately if it is offline. For another backend, copy `.env.example` to `.env.local`, edit `VESS_API_URL` and restart Vite.

```sh
npm ci
npm run dev
```

Open [the terminal](http://localhost:5173). The development and preview servers proxy `/api` to the configured backend. No files or dependencies from the backend repository are imported. Users need to choose their browser wallet once on this origin. Vess remembers the selected provider and public address in this browser. Reloading restores the account when the wallet is unlocked and still permits access. Disconnect clears the selection.

Wallet icon fallbacks come from [RainbowKit](https://github.com/rainbow-me/rainbowkit/tree/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors) under the [included license](public/wallets/LICENSE).

Normal use connects to **live protocols**. Transaction confirmations can move funds. Browser storage and pending transfer tracking are scoped to the original site and port. Keep the original tab available for any pending transfers. Never copy wallet secrets or private keys into frontend environment files.

Hyperliquid and Derive orders are signed by a trading key that the wallet approves once. It can trade but never withdraw, and expires after 7 days. Vess keeps it in this browser (IndexedDB, encrypted with a key the browser will not export) so that closing a position after a reload needs no new approval. Code running on this origin could still use it. Disconnecting, revoking and expiry delete it. See `src/terminal/keyVault.js`.

Fixed yield on Earn comes from Pendle. `src/terminal/hold.js` buys and sells PTs, and checks on chain that one of Pendle's own factories made the market before anything is signed. Markets that cannot be sold back into the deposit token are left out.

The options chart takes prices from Hyperliquid, volatility and open interest by strike from Derive, and a year of implied volatility for BTC and ETH from Deribit's public index. See `src/terminal/optionChart.js`.

Asset logos are listed in `src/terminal/logos.js` and load from Hyperliquid, TradingView, Morpho, CoinGecko and similar public hosts. A letter shows if a logo is missing.

## One transaction from the connected address

Multi-call actions on one chain check for an existing EIP-7702 delegation to [MetaMask EIP7702StatelessDeleGator v1.3.0](https://github.com/MetaMask/delegation-framework/tree/v1.3.0/src/EIP7702) at `0x63c0c19a282a1b52b07dd5a65b58948a07dae32b`. Vess verifies the runtime and sends one atomic call from the user to the same address. The user keeps their existing balances and pays gas. Vess never requests keys or a raw delegation signature.

For other accounts, Vess requests [wallet-managed atomic execution](https://eips.ethereum.org/EIPS/eip-5792) if supported. A wallet advertising `ready` can prompt for an upgrade. Review the implementation in the wallet. Delegation persists until changed or revoked through the wallet. Unsupported accounts review separate steps before proceeding. Bridge settlement, later claims and exchange signatures remain independent.

To use ERC-4337, set `VITE_BUNDLER_URL` in `.env.local` to a browser-accessible HTTPS RPC endpoint that supports EntryPoint v0.7 and delegated accounts. An optional `{chainId}` is replaced with the decimal chain ID. Restart or rebuild. The URL is public, so use no secrets. The bundler receives the address and proposed calls for estimation. A failed unsigned preflight falls back to direct execution. Once signing starts, Vess never resubmits automatically. Check wallet history and the operation hash before retrying an uncertain result.

Run `npm run test:account` with Anvil installed. It forks Arbitrum using `ARB_FORK_URL` or the public endpoint, creates a disposable account and runs Aave and EntryPoint calls locally with a test bundler.

## Credit and portfolio

- **Credit** has three parts: Earn, Borrow and Multiply. Each one starts from the biggest holding in the wallet that it can use, and the asset picker lists the rest of the wallet before other assets. Every market that fits the amount is in the list. The suggested one leaves the most after a year for the amount typed, with network, bridge and swap fees taken off, and stays on a network where the asset already sits if it pays there. The amount has to be at most a twentieth of what is left in the market, so small amounts can go nearly anywhere and large ones only to deep markets (`src/terminal/costs.js`). When the wallet does not have enough, that is said before anything else (`src/terminal/need.js`). Balances used for suggestions are cached for a minute. Every transaction still reads its own balance before it asks for a signature.
- Earn takes dollar tokens, ETH and its staked forms, and bitcoin tokens. Borrow lends dollar tokens against ETH, staked ETH, bitcoin and USDe tokens. The lists come from `EARN`, `DOLLARS` and `BACKING` in the backend's `services/rates/common.ts`, and only contracts in `src/terminal/contracts.js` are shown. New entries there need to be confirmed with the protocol's factory first.
- Deposits and loans from every network are listed. A deposit can be withdrawn in part. A loan can be repaid in part or in full, enlarged, or given more or less collateral.
- Borrow and Earn ask until when. **Any time** is a rate that can move, a date locks it: Morpho Midnight loans on Borrow, Pendle PTs and Midnight on Earn (`src/terminal/fixed.js`). Multiply lists Pendle PT loops and every other pair that a listed lender takes and KyberSwap trades, in one list. When collateral and loan follow the same price (wstETH and ETH, sUSDe and USDT) it earns the difference between the two rates. Otherwise it is a bet on the collateral. What a token earns by itself comes from its issuer through DefiLlama, with Aave and Morpho filling gaps.
- Lenders are Aave v3 and v4, Morpho, SparkLend, Fluid, Compound v3, Venus, Lista, Curve (crvUSD), Liquity v2 and Euler v2. Sky's own vaults are closed to new loans (every debt ceiling is 0), so they are not listed. `src/terminal/lenders.js` puts each behind the same steps (supply, borrow, repay, withdraw), so a new one is added there, in the server's `services/rates`, and as pinned addresses in `contracts.js`. Aave's higher limits for pairs that move together are switched on as part of the transaction.
- When the money is not where a market needs it, `src/terminal/need.js` says what is missing, and the button under the amount opens a bridge or swap through LI.FI from the best holding. On the same network Multiply swaps the deposit as part of opening.
- **Automate** in a loan's row pays a part back before liquidation, or closes the loan at a price (stop loss, take profit). `src/terminal/automate.js` subscribes the loan to DeFi Saver's bots, through a Safe that only the wallet owns and with permission for that loan only. DeFi Saver's minimum is $30,000 on Ethereum and $500 on Arbitrum, Base and Optimism. It covers Aave v3, Spark, Compound and Morpho.
- An open loan can be paid back from the wallet or by selling collateral, and moved: to another lender, to other collateral, to another loan token. `movePlan.js` splits a move into steps that both lenders accept, so it needs no flash loan and no contract of ours. Fluid can be moved away from, not to, and neither looped, because its position number is only known once it lands.
- Extra rewards come from Merkl. Rates and earnings use the base APY only. Eligibility varies.
- **Home** shows an example portfolio until a wallet is connected. The connected public address is sent to Merkl for wallet-wide rewards, which are not part of net worth. **Claim on Merkl** opens Merkl, where you review and sign.
- Home counts each position once, in the part of the app it belongs to. A call, a put and the opposite perpetual of the same size on Derive are shown together as one Yield strategy.
- **Options** has Up and Down, which buy calls and puts on Derive for a dollar amount with the fee included, and Earn, which sells covered calls and cash-secured puts on Rysk. **All options** opens the full Derive chain.
- **Yield** has Vaults, Markets and Stats on their own screens. A market opens a call, a put and a perpetual together through Lockstep's order engine, or at one quote the wallet signs.
- **Perps** keeps the chart, book and ticket on one screen. Indicators and favourites are saved in this browser. The size box starts empty once a wallet is connected, because Hyperliquid orders need no wallet prompt after trading is enabled.
- There is no server-side history. Home saves one value a day per wallet in this browser (`vess-history:<address>`, 31 days), and only when every source answered. The chart starts on the second day.
- Reducing leverage or closing a supported position uses wallet batching, a direct Aave route, or a one-use contract with up to three transactions. The contract is unaudited. Review the collateral limit, network, gas, expiry and permissions before signing. Morpho manager authorization remains recorded. The generated bytecode in `src/terminal/repay-code.js` must match the backend's `repay-code.js` with module exports added after regenerating from `server/Repay.sol`.

## Lockstep Yield

Open [Yield](http://localhost:5173/#yield) with the Vess backend running. The page polls `GET /api/yield/lockstep` every 30 seconds while mounted and checks again after 10 seconds if data is delayed. The backend reads the public feeds used by [Lockstep vaults](https://www.lockstep.fund/vaults) and [Explore](https://www.lockstep.fund/explore). It needs no API key or wallet address. The feeds are undocumented and may change.

Vault yield uses the last 30 days of average funding before fees. Market APYs come from historical and stress scenarios. Both are estimates and losses are possible. Vaults, Markets and Stats stay inside Vess. Open positions are under **Your positions** on Markets, vault balances on Vaults, and Home counts both. Stats adds `GET /api/yield/stats`, polled every 60 seconds, and links to Derive and block explorers so its figures can be checked.

- On Ethereum, Vess uses the [Lagoon deposit flow](https://docs.lagoon.finance/developer-hub/integration/synchronous-deposit-flow). On Arbitrum, Orchard and T3tris use [T3tris requests and claims](https://docs.t3tris.finance/depositors/redeem/). The browser checks the configured vault, USDC address, share token and network before review. An approval can remain if a deposit fails. Curators settle queued requests externally. Return to the vault ticket to claim.
- Derive and Paradex forward/perpetual positions run Lockstep's own code, copied into `src/lockstep`. See below.

Markets puts first the highest APY among the markets that pay at both the 30-day average and the stress funding. A market whose last 30 days would have lost money is never suggested.

### Opening and closing funding positions

`src/lockstep` is generated from [cakewinner/lockstep](https://github.com/cakewinner/lockstep) and is never edited by hand. `src/lockstep/COMMIT` names the source commit. To update it, change Lockstep, then run:

```sh
node scripts/sync-lockstep.mjs ../lockstep
```

`src/lockstep-host` holds what Vess supplies instead: the connected wallet, routes, scoped styles and the market feed.

- **Opening on Derive.** The wallet deposits USDC or reuses an account, then registers a key that can trade one account and cannot withdraw. The Lockstep keeper fills the order in slices at the better of a market maker's quote and the book, never below the 30-minute median price. Partial fills stay hedged.
- **Closing on Derive.** With auto-close on, the keeper closes the perpetual over the settlement window and can reopen above a chosen APY. **Close now** sells the forward back with a price floor. **Hedge** reopens a missing perpetual.
- **Paradex** orders run in the browser with the same protected price, so the tab has to stay open. The account comes from the connected Ethereum wallet. Starknet wallets (Ready, Braavos) are not offered.
- **Without a trading key**, one wallet-signed quote can still open or close all three Derive legs together. See `yieldQuote.js`.

Trading keys are stored in this browser. The keeper receives a copy to work an order, and keeps it while auto-close is on. `VITE_LOCKSTEP_KEEPER_URL` selects the keeper. The default is the **live** one, also in local development. Auto-close settings belong to the browser and site that made them.

The browser tests mock the keeper and the venue and check the exact orders sent. No live order was placed.

## While data loads

A page shows the shape of what is coming, never "Loading", a dash or a made-up $0. `Bone` and `Skeleton` in
`src/components/ui.jsx` draw it, and `bone()` in `src/terminal/shared.js` does the same for the parts a module fills by
itself. Give a shape the size of the real thing, so nothing moves when the data arrives.

## Test without funds

```sh
npm test
```

The tests build the app and start Vite preview on port 5193 in an isolated Chrome profile. They intercept network calls and inject test wallets. No backend, browser extension, live order or real funds are needed. Chrome is the default browser. For bundled Chromium, install it with `npx playwright install chromium` and run `PW_CHANNEL=chromium npm test`.

The browser tests cover the Credit screens, deposit selection and borrowing limits, wallet choice and account restoration, portfolio tokens, the exchange balance filter, a Perps chart, Hyperliquid funding and withdrawal dialogs, sizing an option from dollars, the options chain, phone navigation, a swap quote, Yield navigation, the exact transactions a vault asks the wallet for, quote tampering, and Hyperliquid and Derive orders signed with a saved trading key after a reload. No test reaches a real venue.

## Test wallet

`tests/test-wallet.js` tests the running app against live market data without funds. With the dev server open, run this in the browser console:

```js
const t = await import('/tests/test-wallet.js');
await t.start(); // connects a throwaway address with test balances
await t.all(); // about 40 minutes, or one part: t.earn('USDC', 100), t.loan('ETH', 'USDC', 1), t.multiply('pt', 1000)
t.report(); // prints every step and returns the rows that failed
```

It clicks the real buttons on Ethereum, Base and Arbitrum. Each transaction is simulated on a recent block with `eth_simulateV1`. Nothing is signed or sent, and Hyperliquid and Derive orders are blocked. Reload the page to leave the test. Keeper fills, bridge arrivals and vault settlements are outside its reach. Quote services price the real chain, so later changes to one small Multiply market can fail on slippage. Public endpoints can be slow, so repeat a failed row before you treat it as a bug.

## Local protocol forks

Start the Vess backend on `127.0.0.1:3000`. Install Foundry’s `anvil` and `cast` and use Node 22.12 or later with the project dependencies installed. Run from the frontend directory.

| Command                                                      | Coverage                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:fork`                                          | Lockstep, selected USDC credit markets, Pendle market data, GMX and gTrade account reads, the Arbitrum side of a Hyperliquid deposit, and deployment checks |
| `npm run test:fork -- lockstep`                              | Vess vault reads, exact approval, 100 USDC deposit or request, and cancellation or redemption according to the vault state                                  |
| `npm run test:fork -- quotes`                                | Unsigned LI.FI and Pendle quotes and Tenor transaction preparation, followed by local execution when available                                              |
| `FORK_SHARE_HOLDERS=/path/to/holders.json npm run test:fork` | Separate withdrawal checks with one share copied from an existing balance per vault                                                                         |

The withdrawal fixture is a JSON object mapping `lagoon-usdc`, `orchard` and `t3tris` to **public addresses** with at least one share on the selected fork. Never provide keys. Set `FORK_CHAIN=1` or `FORK_CHAIN=42161` for a single chain. The default public endpoints can be overridden with `ETH_FORK_URL` and `ARB_FORK_URL`.

The runner reads the Vess feeds and public RPCs. It creates private loopback Anvil nodes with chain ID 31337 and checks the client before sending Cast transactions. It seeds disposable balances locally, restores a snapshot after each case and stops the nodes on completion. Tenor checks upstream balances, so its unsigned preview uses a public burn address. Only Anvil impersonates accounts.

The Lockstep checks import the frontend vault code and replace the wallet, confirmations and transaction transport. Credit tests use Vess market validation and call the selected contracts directly. For queued Arbitrum deposits the refund must match the contract preview, with a maximum difference of one USDC base unit from the original deposit. The runner prints any difference. Tests depend on the current block, feed availability, liquidity and public endpoint limits. Curator settlement, cross-chain delivery, keeper fills and off-chain execution require separate verification.

## Build and preview

```sh
npm run build
npm run preview
```

Open [the production preview](http://localhost:4173). The HTML mount point lives in `terminal.html`. Vite maps the root path to it and keeps the query string intact. For static hosting, serve `dist/terminal.html` as the default document, route `/api/*` to the Vess service, and configure response headers on the hosting server. The Vite proxy is a local development tool.

## Code map

- `src/App.jsx` owns hash navigation, the layout and terminal startup. Mounted views retain form inputs across navigation.
- `src/features` contains the React views. `src/components/ui.jsx` holds the shared pieces of the calm layout: amounts, routes, rows, folds and the main button.
- Limit orders on Swap go through KyberSwap's limit order service (`src/terminal/limit.js`). Placing one is a signature, tokens stay in the wallet until it fills, and the filler takes its fee from the price.
- `src/terminal` contains the ES modules for market reads, transaction validation, wallet events, transfer tracking and venue-specific actions. React subscribes to the stores in `stores.js`, and the Credit screens call the modules through `creditActions.js`. Some trading tickets, charts and market lists still update existing DOM elements directly. Keep those element IDs stable.
- `src/styles/terminal.css` uses Tailwind CSS v4 with the `tw:` prefix, the Vess theme, and specialized chart, gauge and responsive styles. `src/styles/calm.css` loads after it with the current palette, frame and layout, for dark and for light. `src/terminal/theme.js` keeps the choice and the colours of the charts.
- `tests` contains the Playwright suite and small public market samples. The samples are only used by tests.

## Connections

| Area                         | Data and actions                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet                       | EIP-6963 discovery, injected EIP-1193 providers, ethers, account and chain events                                                        |
| Home and Credit              | `/api/rates`, `/api/portfolio/tokens`, `/api/tenor`, EVM RPCs, Aave, Spark, Fluid, Morpho, Compound, Pendle, KyberSwap, DefiLlama, Merkl |
| Yield                        | `/api/yield/lockstep` for USDC vaults and options/perpetual funding markets on Derive and Paradex                             |
| Perps                        | `/api/perps`, Hyperliquid REST and WebSocket, GMX and gTrade. Lighter, Aster and dYdX retain their external trade links                  |
| Options                      | `/api/options`, `/api/options/rysk`, `/api/derive/*`, Derive public streams and Rysk quotes                                              |
| Swap, funding and withdrawal | LI.FI, exchange APIs and on-chain balance and receipt checks                                                                             |

The frontend connects directly to some providers in addition to the Vess API. Production hosting needs to allow these HTTPS and WebSocket destinations. The existing server's content security policy documents those origins.
