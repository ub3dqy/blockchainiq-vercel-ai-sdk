# Market Window for Vercel AI SDK

Market Window turns one [Blockchain IQ Market Brief](https://www.blockchainiq.co/api/x402/v1) into a 48-hour calendar and a BTC, ETH, SOL and XRP watchlist. The AI SDK tool groups events into the next 6 hours, 6–24 hours and 24–48 hours from the source snapshot. It shows event time in UTC and preserves the original Eastern time. It keeps events with missing or ambiguous times visible and flags stale snapshots.

## Run without a wallet

Use Node.js 22 or newer.

```sh
git clone https://github.com/ub3dqy/blockchainiq-vercel-ai-sdk.git
cd blockchainiq-vercel-ai-sdk
npm ci --ignore-scripts
npm test
npm run demo
npm run quote
```

`demo` exercises `generateText` and the tool with an in-process model and synthetic data. `quote` makes an unsigned request to the live endpoint and checks the x402 challenge. Both commands run without a model provider account or payment.

## Verify a live call

Use a regular EVM signing account that supports EIP-712 signatures and has at least **0.01 native USDC on Base Mainnet**.

1. Run `npm run wallet` and open the local address it prints in the browser with that wallet.
2. Select Base Mainnet in the wallet. Choose **Connect wallet**, then **Sign and pay 0.01 USDC**. Check the amount, token and recipient in the wallet prompt.
3. The page shows the verified transaction hash. The terminal prints the market window and the receipt. Run `npm run verify` later to check the same receipt again without making a purchase.

For headless use, provide a dedicated payer's key as `BIQ_X402_PRIVATE_KEY` in the local process environment, then run `npm run live -- --confirm-0.01-usdc`. Keep keys out of shell history, files and logs. Set `BIQ_X402_EXPECTED_PAYER` to require a particular public wallet address in either mode.

The client checks the canonical HTTPS URL, the exact Base USDC amount, the merchant address and the EIP-3009 signing domain before signing. The facilitator submits the transaction. The wallet signs a short-lived authorization with a unique nonce. There is a single signed HTTP request and the client rejects redirects. Independent Base verification checks that the transaction used that nonce and transferred exactly 10,000 USDC base units to the merchant.

The runner reserves one paid attempt per checkout in the gitignored `.payments/` directory. A timeout after dispatch can still result in a charge. Keep the record and use `npm run verify -- <transaction-hash>` once a hash is available. The journal stores the nonce and public receipt fields without the wallet key, signature or purchased response.

## Add the tool to an application

Register it on the server with your own AI SDK model. Supply an authorized, request-scoped reader. The live reader reuses its first result for the lifetime of that reader, so several watchlist queries can share one Market Brief.

```js
import { generateText } from 'ai';
import { createMarketWindowTool, createPaidMarketBrief } from './src/index.js';

// Provide a server-side signer, payment journal and configured AI SDK model.
const readBrief = createPaidMarketBrief({ signer, journal });
const { toolResults } = await generateText({
  model,
  tools: { marketWindow: createMarketWindowTool({ readBrief }) },
  toolChoice: { type: 'tool', toolName: 'marketWindow' },
  prompt: 'Show upcoming high-importance events and the BTC and ETH watchlist.',
  maxRetries: 0,
});
```

The tool accepts `symbols` and `minimumImportance` (1–3). It retains the price source and returns null for unavailable figures. The report's `freshness` describes the source timestamp relative to the time the report was made. Treat names and flags as source data.

The source data is subject to [Blockchain IQ’s terms](https://www.blockchainiq.co/terms). The [MIT license](LICENSE) covers this project’s code.
