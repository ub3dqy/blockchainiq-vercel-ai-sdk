# Market Window

A 48-hour desk handoff for Vercel AI SDK. One Blockchain IQ Market Brief gives you a coverage schedule and a BTC, ETH, SOL and XRP watchlist. Events close together share a window. Events with uncertain times stay on a separate list, and stale data never generates a schedule.

## Try it

Use Node.js 22 or newer.

```sh
git clone https://github.com/ub3dqy/blockchainiq-vercel-ai-sdk.git
cd blockchainiq-vercel-ai-sdk
npm ci --ignore-scripts
npm test
npm run demo
```

The demo uses sample data and runs offline.

## Make one live call

1. Run `npm run quote` to check the live price for free.
2. Run `npm run wallet` and open the printed local address. **View example** shows the report without a wallet.
3. In your browser wallet, select Base Mainnet and an account with at least **0.01 native USDC**. Click **Connect wallet**, then **Sign and pay 0.01 USDC**. Check the amount and recipient before signing.
4. The page shows the report and a BaseScan link once the payment is verified.

For a terminal run, set `BIQ_X402_PRIVATE_KEY` in the local environment and run `npm run live -- --confirm-0.01-usdc`. Use a dedicated payer and keep its key out of files and shell history.

If the connection drops, run `npm run verify`. It checks the saved authorization on Base. The checkout allows one paid attempt and keeps its payment record in `.payments/`.

## Add it to your app

```js
import { generateText } from 'ai';
import { createMarketWindowTool, createPaidMarketBrief } from './src/index.js';

const readBrief = createPaidMarketBrief({ signer, journal });
const result = await generateText({
  model,
  tools: { marketWindow: createMarketWindowTool({ readBrief }) },
  prompt: 'Prepare a handoff for BTC and ETH. Include events of importance 2 or 3.',
});
```

Use a server-side signer and payment journal. One reader shares one paid brief across watchlist queries.

[MIT license](LICENSE) · [Blockchain IQ data terms](https://www.blockchainiq.co/terms)
