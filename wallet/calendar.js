import { createHash } from 'node:crypto';

function calendarDate(iso) {
  return new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function calendarText(value) {
  return value
    .replace(/[\\,;]/g, '\\$&')
    .replace(/\r\n|[\n\r\u0085\u2028\u2029]/g, '\\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function foldLine(line) {
  let folded = '';
  let width = 0;
  for (const character of line) {
    const bytes = Buffer.byteLength(character);
    if (width + bytes > 75) {
      folded += '\r\n ';
      width = 1;
    }
    folded += character;
    width += bytes;
  }
  return folded;
}

export function createCoverageCalendar(report) {
  const { status, windows } = report.coverage;
  if (status !== 'ready' || windows.length === 0) return null;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Market Window//Coverage Windows//EN',
  ];
  const stamp = calendarDate(report.checkedAt);
  for (const { startsAt, endsAt, events } of windows) {
    const eventDetails = events.map(({ title, atUtc }) => [title, atUtc]);
    const identity = JSON.stringify([startsAt, endsAt, eventDetails]);
    const uid = createHash('sha256').update(identity).digest('hex');
    const summary = events.map(({ title }) => title).join(' / ');
    const description = events.map(({ atUtc, title }) => {
      const time = atUtc.slice(0, 16).replace('T', ' ');
      return `${time} UTC · ${title}`;
    }).join('\n');

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@market-window`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${calendarDate(startsAt)}`,
      `DTEND:${calendarDate(endsAt)}`,
      `SUMMARY:${calendarText(summary)}`,
      `DESCRIPTION:${calendarText(description)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
