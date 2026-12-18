import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import { planDesk } from '../examples/desk.js';
import { simulatedBrief } from '../examples/simulated-brief.js';

function deskModel() {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [
        { type: 'tool-call', toolName: 'marketWindow', toolCallId: 'desk-1',
          input: JSON.stringify({ symbols: ['BTC', 'ETH'], minimumImportance: 3 }) },
        { type: 'tool-call', toolName: 'marketWindow', toolCallId: 'desk-2',
          input: JSON.stringify({ symbols: ['SOL', 'XRP'] }) },
      ],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    },
  });
}

test('the SDK example returns separate watchlists and calendars from a shared brief', async () => {
  const shared = Promise.resolve({ brief: simulatedBrief });
  const reports = await planDesk({
    model: deskModel(),
    prompt: 'Only major releases for BTC and ETH. All scheduled windows for SOL and XRP.',
    readBrief: () => shared,
    now: () => Date.parse(simulatedBrief.data.asOf),
  });
  assert.deepEqual(reports.map((r) => r.watchlist.map((c) => c.symbol)), [['BTC', 'ETH'], ['SOL', 'XRP']]);
  assert.deepEqual(reports.map((r) => r.coverage.windows.length), [2, 3]);
  assert.equal(reports[0].asOf, reports[1].asOf);
});

test('the SDK example surfaces a reader failure instead of returning a partial report', async () => {
  await assert.rejects(planDesk({
    model: deskModel(),
    readBrief: async () => { throw new Error('Brief unavailable'); },
    prompt: 'Prepare both desks.',
  }), /Brief unavailable/);
});
