import { tool } from 'ai';
import { makeMarketWindow, reportSchema, watchlistInput } from './brief.js';

export { createPaidMarketBrief, getMarketBriefQuote, marketBrief } from './payment.js';

export function createMarketWindowTool({ readBrief, now = Date.now }) {
  if (typeof readBrief !== 'function') throw new TypeError('readBrief is required.');
  return tool({
    description: 'Plan 48 hours of event coverage from one Blockchain IQ Market Brief. Overlapping events share a coverage window. Check freshness and separately list events without confirmed times.',
    inputSchema: watchlistInput,
    outputSchema: reportSchema,
    async execute(input, { abortSignal } = {}) {
      const query = watchlistInput.parse(input);
      abortSignal?.throwIfAborted();
      const { brief } = await readBrief({ signal: abortSignal });
      abortSignal?.throwIfAborted();
      return makeMarketWindow(brief, query, now());
    },
  });
}

export function runMarketWindow({ readBrief, now, signal, input = {} }) {
  const marketWindow = createMarketWindowTool({ readBrief, now });
  return marketWindow.execute(input, { toolCallId: 'market-window', messages: [], abortSignal: signal });
}
