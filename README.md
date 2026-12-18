# Vess terminal

Standalone React frontend for the Vess terminal. Home, Credit, Perps, Options and Swap & Bridge use the same market feeds, wallet connections and transaction logic as the existing application. Yield displays Lockstep vaults and funding markets.

## Local use

Use Node 22.12 or newer. The default API address is `http://127.0.0.1:3000`. Start the existing Vess server separately if it is offline. For another backend, copy `.env.example` to `.env.local`, edit `VESS_API_URL` and restart Vite.

```sh
npm ci
npm run dev
```

Open [the terminal](http://localhost:5173). The development and preview servers proxy `/api` to the configured backend. No files or dependencies from the backend repository are imported. Users need to choose their browser wallet once on this origin. Reloading restores a still-authorized account in the same tab by default. Disconnect clears the selection.

Normal use connects to **live protocols**. Transaction confirmations can move funds. Browser storage and pending transfer tracking are scoped to the original site and port. Keep the original tab available for any pending transfers. Never copy wallet secrets or private keys into frontend environment files.

## Lockstep Yield

Open [Yield](http://localhost:5173/#yield) with the Vess backend running. The page polls `GET /api/yield/lockstep` every 30 seconds while mounted and checks again after 10 seconds if data is delayed. The backend reads the public feeds used by [Lockstep vaults](https://www.lockstep.fund/vaults) and [Explore](https://www.lockstep.fund/explore). It needs no API key or wallet address. The feeds are undocumented and may change.

Vault yield uses the last 30 days of average funding before fees. Market APYs come from historical and stress scenarios. Both are estimates and losses are possible. The Vaults, Explore, Portfolio and How it works pages stay inside Vess.

- On Ethereum, Vess uses the [Lagoon deposit flow](https://docs.lagoon.finance/developer-hub/integration/synchronous-deposit-flow). On Arbitrum, Orchard and T3tris use [T3tris requests and claims](https://docs.t3tris.finance/depositors/redeem/). The browser checks the configured vault, USDC address, share token and network before review. An approval can remain if a deposit fails. Curators settle queued requests externally. Return to the vault ticket to claim.
- Derive forward/perpetual markets use portfolio margin and a [combined quote](https://docs.derive.xyz/api-reference/rfq/privateexecute_quote). The browser checks the three legs, hashes them locally and compares the [unsigned preview](https://docs.derive.xyz/api-reference/rfq/publicexecute_quote_debug) before asking the owner to sign. Quote requests need maker liquidity. An RFQ is not a fill. Portfolio shows the connected owner's Derive positions and offers manual closing for exact, equal-size hedges. There is no keeper. Manage the perpetual before expiry.
- Paradex, Hypercall and the two loan hedge strategies are for comparison only. No live trades or real deposits were used to test these changes. Verify the full lifecycle on a test deployment before production use.

## Test without funds

```sh
npm test
```

The tests build the app and start Vite preview on port 5193 in an isolated Chrome profile. They intercept network calls and inject test wallets. No backend, browser extension, live order or real funds are needed. Chrome is the default browser. For bundled Chromium, install it with `npx playwright install chromium` and run `PW_CHANNEL=chromium npm test`.

The browser tests cover the Credit screens, deposit selection and borrowing limits, wallet choice and account restoration, portfolio tokens, the exchange balance filter, a Perps chart, Hyperliquid funding and withdrawal dialogs, the options views, the mobile menu, a swap quote, Yield navigation, Lagoon wallet reviews and quote tampering. They stop before signing.

## Local protocol forks

Start the Vess backend on `127.0.0.1:3000`. Install Foundry’s `anvil` and `cast` and use Node 22.12 or later with the project dependencies installed. Run from the frontend directory.

| Command | Coverage |
| --- | --- |
| `npm run test:fork` | Lockstep, selected USDC credit markets, Pendle market data, GMX and gTrade account reads, the Arbitrum side of a Hyperliquid deposit, and deployment checks |
| `npm run test:fork -- lockstep` | Vess vault reads, exact approval, 100 USDC deposit or request, and cancellation or redemption according to the vault state |
| `npm run test:fork -- quotes` | Unsigned LI.FI and Pendle quotes and Tenor transaction preparation, followed by local execution when available |
| `FORK_SHARE_HOLDERS=/path/to/holders.json npm run test:fork` | Separate withdrawal checks with one share copied from an existing balance per vault |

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

- `src/App.jsx` owns hash navigation, the responsive layout, and terminal startup. Mounted views retain form inputs across navigation.
- `src/features` contains the React views for Home, portfolio balances, Credit, Yield, Perps, Options and Swap. `src/components` holds the sidebar, wallet picker and transfer dialogs.
- `src/terminal` contains the ES modules for market reads, transaction validation, wallet events, transfer tracking and venue-specific actions. React subscribes to the stores in `stores.js`. Some trading tickets, charts and market lists still update existing DOM elements directly. Keep those element IDs stable.
- `src/styles/terminal.css` uses Tailwind CSS v4 with the `tw:` prefix, the Vess theme, and specialized chart, gauge and responsive styles.
- `tests` contains the Playwright suite and small public market samples. The samples are only used by tests.

## Connections

| Area | Data and actions |
| --- | --- |
| Wallet | EIP-6963 discovery, injected EIP-1193 providers, ethers, account and chain events |
| Home and Credit | `/api/rates`, `/api/portfolio/tokens`, `/api/tenor`, EVM RPCs, Aave, Spark, Fluid, Morpho, Pendle, KyberSwap |
| Yield | `/api/yield/lockstep` for USDC vaults and options/perpetual funding markets on Derive, Paradex and Hypercall |
| Perps | `/api/perps`, Hyperliquid REST and WebSocket, GMX and gTrade. Lighter, Aster and dYdX retain their external trade links |
| Options | `/api/options`, `/api/options/rysk`, `/api/derive/*`, Derive public streams and Rysk quotes |
| Swap, funding and withdrawal | LI.FI, exchange APIs and on-chain balance and receipt checks |

The frontend connects directly to some providers in addition to the Vess API. Production hosting needs to allow these HTTPS and WebSocket destinations. The existing server's content security policy documents those origins.
