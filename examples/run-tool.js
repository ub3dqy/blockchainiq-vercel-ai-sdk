import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMarketWindowTool } from '../src/index.js';
import { simulatedBrief } from './simulated-brief.js';

export async function runMarketWindow({ readBrief, now, signal, input = {} }) {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{
        type: 'tool-call',
        toolCallId: 'market-window-1',
        toolName: 'marketWindow',
        input: JSON.stringify(input),
      }],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    },
  });

  const result = await generateText({
    model,
    tools: { marketWindow: createMarketWindowTool({ readBrief, now }) },
    toolChoice: { type: 'tool', toolName: 'marketWindow' },
    prompt: 'Prepare the next desk handoff with coverage windows and the spot watchlist.',
    maxRetries: 0,
    abortSignal: signal,
  });
  const error = result.steps[0]?.content.find((part) => part.type === 'tool-error');
  if (error) throw new Error(error.error instanceof Error ? error.error.message : 'The market tool failed.');
  const output = result.toolResults[0]?.output;
  if (!output) throw new Error('No market window was returned.');
  return output;
}

export function runExample() {
  return runMarketWindow({
    readBrief: async () => ({ brief: simulatedBrief }),
    now: () => Date.parse(simulatedBrief.data.asOf) + 4_000,
  });
}
