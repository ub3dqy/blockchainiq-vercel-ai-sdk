import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runExample } from '../examples/run-tool.js';
import { createCoverageCalendar } from '../wallet/calendar.js';

const unfold = (file) => file.replace(/\r\n /g, '');

test('calendar entries preserve the grouped UTC windows and stable IDs', async () => {
  const report = await runExample();
  const calendar = unfold(createCoverageCalendar(report));
  const entries = [...calendar.matchAll(/BEGIN:VEVENT\r\n([\s\S]*?)\r\nEND:VEVENT/g)];
  assert.equal(entries.length, 3);
  assert.match(entries[0][1], /DTSTAMP:20261128T130004Z\r\n/);
  assert.match(entries[0][1], /DTSTART:20261128T140000Z\r\nDTEND:20261128T150500Z/);
  assert.match(entries[0][1], /SUMMARY:Example macro release \/ Example policy remarks/);
  assert.ok(entries[0][1].includes(
    'DESCRIPTION:2026-11-28 14:30 UTC · Example macro release\\n2026-11-28 14:50 UTC · Example policy remarks',
  ));
  assert.doesNotMatch(calendar, /time to be confirmed/);

  const ids = [...calendar.matchAll(/^UID:(.+)$/gm)].map((match) => match[1]);
  assert.equal(new Set(ids).size, entries.length);
  report.checkedAt = '2026-11-28T13:00:05.000Z';
  const exportedAgain = unfold(createCoverageCalendar(report));
  assert.deepEqual([...exportedAgain.matchAll(/^UID:(.+)$/gm)].map((match) => match[1]), ids);
});

test('calendar labels keep their punctuation and Unicode within folded lines', async () => {
  const report = await runExample();
  const suffix = 'Данные 予定 '.repeat(11).trimEnd();
  report.coverage.windows[0].events[0].title = 'Macro, policy; C:\\Notes\r\n' + suffix;
  const calendar = createCoverageCalendar(report);
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'));
  assert.match(calendar, /\r\n /);
  assert.ok(calendar.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
  assert.ok(unfold(calendar).includes('SUMMARY:Macro\\, policy\\; C:\\\\Notes\\n' + suffix));
});

test('empty or stale coverage has no calendar to download', async () => {
  const report = await runExample();
  report.coverage.status = 'refresh';
  assert.equal(createCoverageCalendar(report), null);
  report.coverage = { ...report.coverage, status: 'ready', windows: [] };
  assert.equal(createCoverageCalendar(report), null);
});
