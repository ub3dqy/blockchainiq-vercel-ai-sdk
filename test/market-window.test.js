import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simulatedBrief } from '../examples/simulated-brief.js';
import { createMarketWindowTool, runMarketWindow } from '../src/index.js';

const start = Date.parse(simulatedBrief.data.asOf);

test('the SDK tool groups nearby events and keeps the original price source', async () => {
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
  assert.deepEqual(report.coverage.windows[0], {
    startsAt: '2026-11-28T14:00:00.000Z',
    endsAt: '2026-11-28T15:05:00.000Z',
    events: [
      { title: 'Example macro release', atUtc: '2026-11-28T14:30:00.000Z', importance: 3 },
      { title: 'Example policy remarks', atUtc: '2026-11-28T14:50:00.000Z', importance: 3 },
    ],
  });
  assert.equal(report.coverage.windows.length, 3);
  const xrp = report.watchlist.find(({ symbol }) => symbol === 'XRP');
  assert.equal(xrp.priceSource, 'biq');
  assert.equal(xrp.change7dPct, 1.9);
  assert.equal(xrp.change30dPct, 2.5);
});

test('requested assets are explicit and source data quality stays visible', async () => {
  const brief = structuredClone(simulatedBrief);
  brief.data.coins = [{ symbol: 'eth', price: 0, change24h: 0 }];
  const tool = createMarketWindowTool({ readBrief: async () => ({ brief }), now: () => start + 11 * 60_000 });
  const report = await tool.execute({ symbols: ['ETH', 'SOL', 'ETH'], minimumImportance: 3 });
  assert.deepEqual(tool.outputSchema.parse(report), report);
  assert.equal(report.freshness, 'stale');
  assert.equal(report.coverage.status, 'refresh');
  assert.deepEqual(report.coverage.windows, []);
  assert.deepEqual(report.watchlist, [
    { symbol: 'ETH', priceUsd: 0, change24hPct: 0, change7dPct: null, change30dPct: null, priceSource: null },
    { symbol: 'SOL', priceUsd: null, change24hPct: null, change7dPct: null, change30dPct: null, priceSource: null },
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

test('coverage starts at the review time and ends inside the 48-hour snapshot', async () => {
  const brief = structuredClone(simulatedBrief);
  brief.data.events = [
    { date: '2026-11-28', time: '08:05', title: 'Imminent', category: 'Macro', importance: 3 },
    { date: '2026-11-30', time: '08:00', title: 'Boundary', category: 'Crypto', importance: 2 },
    { date: '2026-11-30', time: '08:01', title: 'Outside', category: 'Macro', importance: 3 },
  ];
  const tool = createMarketWindowTool({ readBrief: async () => ({ brief }), now: () => start + 4 * 60_000 });
  const report = await tool.execute({});
  const [first, last] = report.coverage.windows;
  assert.equal(first.startsAt, '2026-11-28T13:04:00.000Z');
  assert.equal(last.endsAt, '2026-11-30T13:00:00.000Z');
  assert.deepEqual(last.events.map((item) => item.title), ['Boundary']);
});

test('SDK input filters the handoff and skipped spring times stay unconfirmed', async () => {
  const brief = structuredClone(simulatedBrief);
  brief.data.asOf = '2026-03-08T05:00:00Z';
  brief.data.events = [
    { date: '2026-03-08', time: '02:30', title: 'Skipped wall time', category: 'Macro', importance: 3 },
    { date: '2026-03-08', time: '03:30', title: 'Lower importance', category: 'Macro', importance: 2 },
    { date: '2026-03-08', time: '04:30', title: 'Timed event', category: 'Macro', importance: 3 },
  ];
  const report = await runMarketWindow({
    readBrief: async () => ({ brief }),
    now: () => Date.parse(brief.data.asOf),
    input: { symbols: ['ETH'], minimumImportance: 3 },
  });
  assert.deepEqual(report.watchlist.map((item) => item.symbol), ['ETH']);
  assert.equal(report.eventsWithoutReliableTime[0].title, 'Skipped wall time');
  assert.deepEqual(report.coverage.windows[0].events, [
    { title: 'Timed event', atUtc: '2026-03-08T08:30:00.000Z', importance: 3 },
  ]);
});

test('a source clock ahead of the reader leaves the schedule empty', async () => {
  const tool = createMarketWindowTool({
    readBrief: async () => ({ brief: simulatedBrief }),
    now: () => start - 3 * 60_000,
  });
  const report = await tool.execute({});
  assert.equal(report.freshness, 'source-clock-ahead');
  assert.equal(report.coverage.status, 'refresh');
  assert.deepEqual(report.coverage.windows, []);
});

test('a cancelled tool call never reaches the reader', async () => {
  await assert.rejects(runMarketWindow({
    readBrief: async () => assert.fail('cancelled call reached payment'),
    signal: AbortSignal.abort(new Error('Cancelled')),
  }), /Cancelled/);
});

test('injected tool parameters fail before purchasing data', async () => {
  const tool = createMarketWindowTool({
    readBrief: async () => assert.fail('invalid request reached payment'),
  });
  await assert.rejects(tool.execute({ asset: 'https://example.invalid' }), /Unrecognized key/);
});
