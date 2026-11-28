import { tool } from 'ai';
import { makeMarketWindow, watchlistInput } from './brief.js';

export { createPaidMarketBrief, getMarketBriefQuote, marketBrief } from './payment.js';

export function createMarketWindowTool({ readBrief, now = Date.now }) {
  if (typeof readBrief !== 'function') throw new TypeError('readBrief is required.');
  return tool({
    description: 'Build a 48-hour crypto calendar and spot watchlist from one Blockchain IQ Market Brief. Read freshness before describing a result as current.',
    inputSchema: watchlistInput,
    async execute(input, { abortSignal } = {}) {
      const query = watchlistInput.parse(input);
      const { brief } = await readBrief({ signal: abortSignal });
      abortSignal?.throwIfAborted();
      return makeMarketWindow(brief, query, now());
    },
  });
}
