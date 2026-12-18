# Vess protocol checks, 18 December 2026

Foundry Anvil and Cast 1.5.1, Node 24.10.0, local Vess API on port 3000. All transactions went to disposable loopback nodes with chain ID 31337. Public RPCs supplied fork state. Quote services received unsigned requests. No mainnet transaction, wallet key or live order was used.

## Lockstep

The tests called Vess’s `vaultBalance` and `vaultAction` with a local transport and automatic confirmation. The wallet connection and confirmation UI were replaced. The contracts determined the processing mode. All three accepted queued requests.

| Vault | Request and cancel 100 USDC | Request redemption of one existing share | Settlement |
| --- | --- | --- | --- |
| Lagoon, Ethereum | Refunded 100 USDC | One share queued | No new settlement or claim tested |
| Orchard, Arbitrum | Refunded 99.999999 USDC | Cancelled and recovered one share | Claimed shares from a previously settled deposit |
| T3tris, Arbitrum | Refunded 99.999999 USDC | Cancelled and recovered one share | No new settlement or claim tested |

The first exact-refund assertion failed for both Arbitrum vaults. Each contract’s `previewDecreaseDepositRequest` returned 99,999,999 base units for 100,000,000 requested. The repeated check required the actual credit to match the preview and allowed at most one base unit of difference from principal. Both queues cleared. The first test did not establish why the previews differ from principal.

Deposit checks ran at Ethereum block 26656626 and Arbitrum block 534438906. Withdrawal checks used blocks 26656610 and 534438235. A separate Orchard claim at Arbitrum block 534439456 used an existing claimable position from public events. The original beneficiary’s local share increase equalled their claimable balance, which then went to zero. This did not settle any new request. Instant deposits, curator operations and USDC payout after redemption remain unverified.

## Other checks

| Coverage | Observed result |
| --- | --- |
| Aave V3, Morpho and Fluid on Ethereum and Arbitrum, SparkLend on Ethereum | All seven selected USDC markets accepted a 50 USDC deposit and withdrawal. Net change was within one base unit of principal. All seven loan checks borrowed 50 USDC against 0.2 ETH or WETH, repaid it and closed the position. |
| LI.FI | A same-chain 50 USDC to WETH swap on each chain reached its quoted minimum. No cross-chain route was settled. |
| Pendle | Ethereum PT-strUSD-25FEB2027 market and expiry matched. A 100 USDC purchase passed Vess calldata validation and delivered at least the minimum PT. The leveraged loop and sale were not exercised. |
| Tenor | The upstream API could not see a locally topped-up account. An unsigned preview for the public burn address, already holding USDC at the snapshot, passed Vess validation. Prepared transactions mined locally and debited 100 USDC. Maturity and exit were not tested. |
| GMX, gTrade | Empty positions or trades and orders decoded on Arbitrum. No keeper fills were exercised. |
| Hyperliquid | The Arbitrum bridge balance increased by 10 USDC on the fork. Exchange credit and order execution were not tested. |
| Rysk | Ethereum pool and processor had deployed code. No option fill was tested. |
| Derive | Simulated wallet, quote and bridge checks only. No live hedge or position settlement was tested. |

The combined contract checks used Ethereum block 26656633 and Arbitrum block 534439522. The quote checks used blocks 26656631 and 534439260. Separate Vess bridge simulations used mock venues and a mock relayer. All 13 browser tests passed with intercepted network calls.

See [local protocol forks](../README.md#local-protocol-forks) for rerun instructions. The default runner uses the latest block. Selected markets, fees, balances, queue states and quote availability can change.
