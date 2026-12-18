import { generateText } from 'ai';
import { createMarketWindowTool } from '../src/index.js';

// Supply a reader that has already been approved for this checkout.
export async function planDesk({ model, readBrief, prompt, now, abortSignal }) {
  const marketWindow = createMarketWindowTool({ readBrief, now });
  const result = await generateText({
    model,
    prompt,
    tools: { marketWindow },
    toolChoice: { type: 'tool', toolName: 'marketWindow' },
    maxRetries: 0,
    abortSignal,
  });

  const failure = result.content.find((part) => part.type === 'tool-error');
  if (failure) throw failure.error;
  const reports = result.toolResults.map(({ output }) => output);
  if (!reports.length) throw new Error('No market window was requested.');
  return reports;
}
