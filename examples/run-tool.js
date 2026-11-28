import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMarketWindowTool } from '../src/index.js';

export async function runMarketWindow({ readBrief, now, signal }) {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{
        type: 'tool-call',
        toolCallId: 'market-window-1',
        toolName: 'marketWindow',
        input: '{}',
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
    prompt: 'Show the next 48 hours of scheduled crypto and macro events.',
    maxRetries: 0,
    abortSignal: signal,
  });
  const error = result.steps[0]?.content.find((part) => part.type === 'tool-error');
  if (error) throw new Error(error.error instanceof Error ? error.error.message : 'The market tool failed.');
  const output = result.toolResults[0]?.output;
  if (!output) throw new Error('The AI SDK did not return a market window.');
  return output;
}
