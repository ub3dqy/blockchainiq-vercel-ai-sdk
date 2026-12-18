import { z } from 'zod';

const symbols = ['BTC', 'ETH', 'SOL', 'XRP'];
const minute = 60 * 1000;
const hour = 60 * minute;
const leadMinutes = 30;
const followUpMinutes = 15;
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
  change7d: z.number().nullish(),
  change30d: z.number().nullish(),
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

// Keep the archive limited to the public result, even if the API adds fields.
const timestamp = z.iso.datetime({ offset: true });
const eventDetails = z.object({
  ...event.pick({ title: true, category: true, importance: true }).shape,
  dateET: event.shape.date,
  timeET: event.shape.time,
});
const timedEvents = z.array(eventDetails.extend({ atUtc: timestamp })).max(200);
export const reportSchema = z.object({
  source: marketData.shape.source,
  asOf: timestamp,
  checkedAt: timestamp,
  freshness: z.enum(['recent', 'stale', 'source-clock-ahead']),
  windowEndsAt: timestamp,
  calendarTimeZone: z.literal(eventZone),
  timeline: z.object({ next6Hours: timedEvents, hours6To24: timedEvents, hours24To48: timedEvents }),
  eventsWithoutReliableTime: z.array(eventDetails).max(200),
  coverage: z.object({
    status: z.enum(['ready', 'refresh']),
    minimumImportance: event.shape.importance,
    leadMinutes: z.number().int().nonnegative(),
    followUpMinutes: z.number().int().nonnegative(),
    windows: z.array(z.object({
      startsAt: timestamp,
      endsAt: timestamp,
      events: z.array(event.pick({ title: true, importance: true }).extend({ atUtc: timestamp })).min(1).max(200),
    })).max(200),
  }),
  watchlist: z.array(z.object({
    symbol: z.enum(symbols),
    priceUsd: z.number().nonnegative().nullable(),
    change24hPct: z.number().nullable(),
    change7dPct: z.number().nullable(),
    change30dPct: z.number().nullable(),
    priceSource: z.string().max(40).nullable(),
  })).min(1).max(4),
  sourceFlags: marketData.shape.data.shape.flags,
});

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

function buildCalendar(events, start, end, minimumImportance) {
  const firstDate = easternDate(start);
  const lastDate = easternDate(end);
  const scheduled = [];
  const unscheduled = [];

  for (const { date, time, title, category, importance } of events) {
    if (importance < minimumImportance || date < firstDate || date > lastDate) continue;
    const at = eventInstant(date, time);
    const details = { title, category, importance, dateET: date, timeET: time ?? null };
    if (at === null) {
      unscheduled.push(details);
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

  return { timeline, scheduled, eventsWithoutReliableTime: unscheduled };
}

function coverageWindows(events, from, through) {
  const windows = [];
  for (const event of events) {
    const starts = Math.max(from, event.at - leadMinutes * minute);
    const ends = Math.min(through, event.at + followUpMinutes * minute);
    if (starts >= ends) continue;
    const eventSlot = { title: event.title, atUtc: event.atUtc, importance: event.importance };
    const last = windows.at(-1);
    if (last && starts <= last.ends) {
      last.ends = Math.max(last.ends, ends);
      last.events.push(eventSlot);
      continue;
    }
    windows.push({ starts, ends, events: [eventSlot] });
  }
  return windows.map(({ starts, ends, events }) => ({
    startsAt: new Date(starts).toISOString(),
    endsAt: new Date(ends).toISOString(),
    events,
  }));
}

export function makeMarketWindow(brief, input, now) {
  const parsed = marketData.safeParse(brief);
  if (!parsed.success) throw new Error('The Market Brief did not match its published format.');
  const { source, data } = parsed.data;
  const start = Date.parse(data.asOf);
  const end = start + 48 * hour;
  const age = now - start;
  let freshness = 'recent';
  if (age < -2 * minute) freshness = 'source-clock-ahead';
  if (age > 10 * minute) freshness = 'stale';
  const minimumImportance = input.minimumImportance ?? 2;
  const { timeline, scheduled, eventsWithoutReliableTime } = buildCalendar(data.events, start, end, minimumImportance);
  const symbolsToShow = [...new Set(input.symbols ?? symbols)];
  const snapshots = new Map(data.coins.map((item) => [item.symbol, item]));
  const watchlist = symbolsToShow.map((symbol) => {
    const snapshot = snapshots.get(symbol);
    return {
      symbol,
      priceUsd: snapshot?.price ?? null,
      change24hPct: snapshot?.change24h ?? null,
      change7dPct: snapshot?.change7d ?? null,
      change30dPct: snapshot?.change30d ?? null,
      priceSource: snapshot?.priceSource ?? null,
    };
  });

  return {
    source,
    asOf: data.asOf,
    checkedAt: new Date(now).toISOString(),
    freshness,
    windowEndsAt: new Date(end).toISOString(),
    calendarTimeZone: eventZone,
    timeline,
    eventsWithoutReliableTime,
    coverage: {
      status: freshness === 'recent' ? 'ready' : 'refresh',
      minimumImportance,
      leadMinutes,
      followUpMinutes,
      windows: freshness === 'recent' ? coverageWindows(scheduled, Math.max(now, start), end) : [],
    },
    watchlist,
    sourceFlags: data.flags,
  };
}
