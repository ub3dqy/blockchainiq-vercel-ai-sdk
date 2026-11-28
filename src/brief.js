import { z } from 'zod';

const symbols = ['BTC', 'ETH', 'SOL', 'XRP'];
const hour = 60 * 60 * 1000;
const eventZone = 'America/New_York';
const eventClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: eventZone,
  timeZoneName: 'longOffset',
});
const clockTime = /^([01]\d|2[0-3]):[0-5]\d$/;

const coin = z.object({
  symbol: z.string().max(12).transform((value) => value.toUpperCase()),
  price: z.number().nonnegative().nullish(),
  change24h: z.number().nullish(),
  priceSource: z.string().max(40).nullish(),
});
const event = z.object({
  date: z.iso.date(),
  time: z.string().max(32).nullish(),
  title: z.string().min(1).max(240),
  category: z.string().min(1).max(80),
  importance: z.number().int().min(1).max(3),
});
const marketData = z.object({
  source: z.literal('Blockchain IQ'),
  data: z.object({
    asOf: z.iso.datetime({ offset: true }),
    coins: z.array(coin).max(16),
    events: z.array(event).max(200),
    flags: z.array(z.string().max(512)).max(40),
  }),
});

export const watchlistInput = z.object({
  symbols: z.array(z.enum(symbols)).min(1).max(4).optional()
    .describe('Spot snapshots to include. Defaults to BTC, ETH, SOL and XRP.'),
  minimumImportance: z.number().int().min(1).max(3).optional()
    .describe('Lowest calendar importance to include. Defaults to 2.'),
}).strict();

function easternOffset(instant) {
  const label = eventClock.formatToParts(instant).find((part) => part.type === 'timeZoneName').value;
  const [, sign, hours, minutes] = /^GMT([+-])(\d\d):(\d\d)$/.exec(label);
  return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
}

function eventInstant(date, time) {
  if (!time || !clockTime.test(time)) return null;
  const wallTime = Date.parse(`${date}T${time}:00Z`);
  // Try each offset around the event date. A fall-back time has two matches and a skipped spring time has none.
  const offsets = new Set([easternOffset(wallTime - 24 * hour), easternOffset(wallTime + 24 * hour)]);
  const matches = [...offsets].map((offset) => wallTime - offset)
    .filter((instant) => instant + easternOffset(instant) === wallTime);
  return matches.length === 1 ? matches[0] : null;
}

function easternDate(instant) {
  return new Date(instant + easternOffset(instant)).toISOString().slice(0, 10);
}

function buildCalendar(events, start, minimumImportance) {
  const end = start + 48 * hour;
  const firstDate = easternDate(start);
  const lastDate = easternDate(end);
  const scheduled = [];
  const unscheduled = [];

  for (const { date, time, title, category, importance } of events) {
    if (importance < minimumImportance) continue;
    const at = eventInstant(date, time);
    const details = { title, category, importance, dateET: date, timeET: time ?? null };
    if (at === null) {
      if (date >= firstDate && date <= lastDate) unscheduled.push(details);
      continue;
    }
    if (at < start || at > end) continue;
    scheduled.push({ ...details, at, atUtc: new Date(at).toISOString() });
  }

  scheduled.sort((left, right) => left.at - right.at || right.importance - left.importance);
  unscheduled.sort((left, right) => left.dateET.localeCompare(right.dateET) || right.importance - left.importance);
  const timeline = { next6Hours: [], hours6To24: [], hours24To48: [] };
  for (const { at, ...details } of scheduled) {
    const elapsed = at - start;
    if (elapsed < 6 * hour) {
      timeline.next6Hours.push(details);
    } else if (elapsed < 24 * hour) {
      timeline.hours6To24.push(details);
    } else {
      timeline.hours24To48.push(details);
    }
  }

  return { timeline, eventsWithoutReliableTime: unscheduled };
}

export function makeMarketWindow(brief, input, now) {
  const { source, data } = marketData.parse(brief);
  const start = Date.parse(data.asOf);
  const age = now - start;
  let freshness = 'recent';
  if (age < -2 * 60_000) freshness = 'source-clock-ahead';
  if (age > 10 * 60_000) freshness = 'stale';
  const symbolsToShow = [...new Set(input.symbols ?? symbols)];
  const snapshots = new Map(data.coins.map((item) => [item.symbol, item]));
  const watchlist = symbolsToShow.map((symbol) => {
    const snapshot = snapshots.get(symbol);
    return {
      symbol,
      priceUsd: snapshot?.price ?? null,
      change24hPct: snapshot?.change24h ?? null,
      priceSource: snapshot?.priceSource ?? null,
    };
  });

  return {
    source,
    asOf: data.asOf,
    checkedAt: new Date(now).toISOString(),
    freshness,
    windowEndsAt: new Date(start + 48 * hour).toISOString(),
    calendarTimeZone: eventZone,
    ...buildCalendar(data.events, start, input.minimumImportance ?? 2),
    watchlist,
    sourceFlags: data.flags,
  };
}
