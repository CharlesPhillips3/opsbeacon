// OpsBeacon — business-hours calendar math for SLA clocks.
// Mirrored line-for-line in data-template/.github/opsbeacon/monitor.py
// (tests/test_parity.py checks that both give identical answers).
//
// A calendar is null (clocks run 24x7) or:
//   { tz: 'America/Detroit', days: Set<0..6> (0 = Sunday), start: minutes, end: minutes, holidays: Set<'YYYY-MM-DD'> }

const MIN = 60 * 1000;
const DAY_MS = 86400000;
export const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const fmtCache = new Map();
function formatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return fmtCache.get(tz);
}

export function validTimeZone(tz) {
  try { formatter(tz); return true; } catch { return false; }
}

// Wall-clock parts of an instant in a time zone.
export function zonedParts(ms, tz) {
  const o = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour % 24, mm: +o.minute, ss: +o.second };
}

function offsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ms / 1000) * 1000;
}

// Instant for a wall-clock time in a zone (DST-aware).
export function zonedToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - offsetMs(guess, tz);
  return guess - offsetMs(first, tz);
}

function parseHM(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return fallback;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v <= 1440 ? v : fallback;
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/** Turn config.business_hours into a calendar, or null for 24x7. */
export function normalizeCalendar(bh) {
  if (!bh || !bh.enabled) return null;
  const tz = validTimeZone(bh.timezone) ? bh.timezone : 'UTC';
  const days = new Set((bh.days || ['mon', 'tue', 'wed', 'thu', 'fri'])
    .map((d) => DAY_NAMES.indexOf(String(d).slice(0, 3).toLowerCase())).filter((i) => i >= 0));
  const start = parseHM(bh.start, 480);
  const end = parseHM(bh.end, 1020);
  if (!days.size || end <= start) return null;
  return { tz, days, start, end, holidays: new Set((bh.holidays || []).map(String)) };
}

function localDay(ms, tz) {
  const p = zonedParts(ms, tz);
  return { y: p.y, m: p.m, d: p.d };
}

function addDays(day, n) {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d) + n * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function dayIndex(day) { return Math.round(Date.UTC(day.y, day.m - 1, day.d) / DAY_MS); }

function businessWindow(day, cal) {
  const dow = new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay();
  if (!cal.days.has(dow) || cal.holidays.has(ymd(day.y, day.m, day.d))) return null;
  return [
    zonedToUtc(day.y, day.m, day.d, Math.floor(cal.start / 60), cal.start % 60, cal.tz),
    zonedToUtc(day.y, day.m, day.d, Math.floor(cal.end / 60), cal.end % 60, cal.tz),
  ];
}

/** Minutes of calendar time between two instants (0 if b <= a). */
export function calendarMinutes(a, b, cal) {
  if (!(b > a)) return 0;
  if (!cal) return (b - a) / MIN;
  let total = 0;
  const first = localDay(a, cal.tz);
  const span = dayIndex(localDay(b, cal.tz)) - dayIndex(first);
  for (let i = 0; i <= Math.min(span, 3700); i++) {
    const w = businessWindow(addDays(first, i), cal);
    if (!w) continue;
    const lo = Math.max(w[0], a);
    const hi = Math.min(w[1], b);
    if (hi > lo) total += (hi - lo) / MIN;
  }
  return total;
}

/** The instant that is `minutes` of calendar time after `start`. */
export function addCalendarMinutes(start, minutes, cal) {
  if (!cal) return start + minutes * MIN;
  if (minutes <= 0) return start;
  let left = minutes * MIN;
  let day = localDay(start, cal.tz);
  for (let i = 0; i < 3700; i++, day = addDays(day, 1)) {
    const w = businessWindow(day, cal);
    if (!w) continue;
    const from = Math.max(w[0], start);
    const avail = w[1] - from;
    if (avail <= 0) continue;
    if (left <= avail) return from + left;
    left -= avail;
  }
  return null;
}

/** Calendar minutes inside [a, b] that fall within any of the intervals. */
export function overlapMinutes(a, b, intervals, cal) {
  let total = 0;
  for (const [s, e] of intervals) {
    const lo = Math.max(a, s);
    const hi = Math.min(b, e);
    if (hi > lo) total += calendarMinutes(lo, hi, cal);
  }
  return total;
}
