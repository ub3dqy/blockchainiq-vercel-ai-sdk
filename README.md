# Market Window

Turn one Blockchain IQ Market Brief into a 48-hour coverage plan with the Vercel AI SDK. See which events share a window, which times still need confirmation and how BTC, ETH, SOL and XRP have moved.

## Try it for free

Use Node.js 22 or newer.

```sh
git clone https://github.com/ub3dqy/blockchainiq-vercel-ai-sdk.git
cd blockchainiq-vercel-ai-sdk
npm ci --ignore-scripts
npm test
npm run demo
```

The demo runs offline. Two events at 14:30 and 14:50 UTC share one window from **14:00 to 15:05**. The desk gets 30 minutes to prepare and 15 minutes after the last event. Unconfirmed times stay off the calendar. A stale brief produces no schedule.

![Two events in the first coverage window](docs/example-handoff.png)

For the browser view, run `npm run wallet`, open the printed address and click **View example**. **Download calendar** saves one calendar entry per window in an `.ics` file.

## Buy one brief

1. Run `npm run quote` to check the price for free.
2. Run `npm run wallet` and open the local address. The page stays available for eight minutes.
3. Select Base Mainnet in your browser wallet. Click **Connect wallet**, then **Sign and pay 0.01 USDC**. Check the recipient and amount before signing.
4. Once Base confirms the payment, the page shows your report, calendar and BaseScan link.

If a signature expires before dispatch, the page lets you sign again. Each checkout allows one paid request.

## Reopen your report

Run `npm run wallet` again in the same folder, or use `npm run report` for JSON. Both open the original snapshot offline. Keep `.payments/` private.

If the connection drops, run `npm run verify` and reload the page. This checks Base for free and unlocks a saved report. A receipt alone cannot recover data the app never received.

For terminal-only purchases, set `BIQ_X402_PRIVATE_KEY` in the environment for a dedicated account. Keep it out of files and shell history. Run `npm run live -- --confirm-0.01-usdc` once.

## Use the SDK tool

Try two watchlists against the same sample brief. Save this as `desks.mjs` in the project root and run `node desks.mjs`.

```js
import { createMarketWindowTool } from './src/index.js';
import { simulatedBrief as brief } from './examples/simulated-brief.js';

const marketWindow = createMarketWindowTool({
  readBrief: async () => ({ brief }),
  now: () => Date.parse(brief.data.asOf),
});

const majors = await marketWindow.execute({ symbols: ['BTC', 'ETH'], minimumImportance: 3 });
const alts = await marketWindow.execute({ symbols: ['SOL', 'XRP'] });
console.log(majors.coverage.windows.length, alts.coverage.windows.length); // 2 3
```

[The `generateText` example](examples/desk.js) takes your configured model and reader. For live data, use one `createPaidMarketBrief({ signer, journal })` reader per approved purchase and omit the demo clock. Concurrent calls share the same brief.

[MIT license](LICENSE) · [Blockchain IQ data terms](https://www.blockchainiq.co/terms)

I may earn a commission if you subscribe through [this referral link](https://www.blockchainiq.co/pricing?ref=ub3dqy).
