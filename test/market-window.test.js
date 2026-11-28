import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runMarketWindow } from '../examples/run-tool.js';
import { simulatedBrief } from '../examples/simulated-brief.js';
import { createMarketWindowTool } from '../src/index.js';

const start = Date.parse(simulatedBrief.data.asOf);

test('the AI SDK runs the tool and returns the calendar and price provenance', async () => {
  let reads = 0;
  const report = await runMarketWindow({
    readBrief: async () => {
      reads += 1;
      return { brief: simulatedBrief };
    },
    now: () => start + 15_000,
  });
  assert.equal(reads, 1);
  assert.equal(report.freshness, 'recent');
  assert.equal(report.timeline.next6Hours[0].atUtc, '2026-11-28T14:30:00.000Z');
  assert.equal(report.timeline.hours6To24.length, 1);
  assert.equal(report.timeline.hours24To48.length, 1);
  assert.equal(report.eventsWithoutReliableTime[0].timeET, null);
  assert.equal(report.watchlist.find(({ symbol }) => symbol === 'XRP').priceSource, 'biq');
});

test('requested assets are explicit and source data quality stays visible', async () => {
  const brief = structuredClone(simulatedBrief);
  brief.data.coins = [{ symbol: 'eth', price: 0, change24h: 0 }];
  const tool = createMarketWindowTool({ readBrief: async () => ({ brief }), now: () => start + 11 * 60_000 });
  const report = await tool.execute({ symbols: ['ETH', 'SOL', 'ETH'], minimumImportance: 3 });
  assert.equal(report.freshness, 'stale');
  assert.deepEqual(report.watchlist, [
    { symbol: 'ETH', priceUsd: 0, change24hPct: 0, priceSource: null },
    { symbol: 'SOL', priceUsd: null, change24hPct: null, priceSource: null },
  ]);
  assert.equal(report.eventsWithoutReliableTime.length, 0);
  assert.equal(report.timeline.hours6To24.length, 0);
});

test('the calendar does not assign a UTC instant to ambiguous Eastern times', async () => {
  const brief = structuredClone(simulatedBrief);
  brief.data.asOf = '2026-11-01T04:00:00Z';
  brief.data.events = [
    { date: '2026-11-01', time: '01:15', title: 'Repeated wall time', category: 'Macro', importance: 3 },
    { date: '2026-11-01', time: '02:30', title: 'Standard time', category: 'Macro', importance: 3 },
    { date: '2026-11-03', time: '01:30', title: 'Beyond the snapshot', category: 'Macro', importance: 3 },
  ];
  const tool = createMarketWindowTool({
    readBrief: async () => ({ brief }),
    now: () => Date.parse(brief.data.asOf),
  });
  const report = await tool.execute({});
  assert.equal(report.eventsWithoutReliableTime[0].title, 'Repeated wall time');
  assert.equal(report.timeline.next6Hours[0].atUtc, '2026-11-01T07:30:00.000Z');
  assert.equal(report.timeline.hours24To48.length, 0);
});

test('injected tool parameters fail before purchasing data', async () => {
  const tool = createMarketWindowTool({
    readBrief: async () => assert.fail('invalid request reached payment'),
  });
  await assert.rejects(tool.execute({ asset: 'https://example.invalid' }), /Unrecognized key/);
});
