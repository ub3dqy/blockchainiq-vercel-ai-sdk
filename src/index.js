import { tool } from 'ai';
import { makeMarketWindow, watchlistInput } from './brief.js';

export { createPaidMarketBrief, getMarketBriefQuote, marketBrief } from './payment.js';

export function createMarketWindowTool({ readBrief, now = Date.now }) {
  if (typeof readBrief !== 'function') throw new TypeError('readBrief is required.');
  return tool({
    description: 'Plan 48 hours of event coverage from one Blockchain IQ Market Brief. Overlapping events share a coverage window. Check freshness and separately list events without confirmed times.',
    inputSchema: watchlistInput,
    async execute(input, { abortSignal } = {}) {
      const query = watchlistInput.parse(input);
      const { brief } = await readBrief({ signal: abortSignal });
      abortSignal?.throwIfAborted();
      return makeMarketWindow(brief, query, now());
    },
  });
}
