// Runs SLA/calendar cases through the console's JS code; used by tests/test_parity.py.
import { readFileSync } from 'node:fs';
import { normalizeCalendar, calendarMinutes, addCalendarMinutes } from '../docs/js/calendar.js';
import { slaState } from '../docs/js/model.js';

const cases = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const out = cases.map((c) => {
  if (c.kind === 'minutes') return calendarMinutes(c.a, c.b, normalizeCalendar(c.bh));
  if (c.kind === 'add') return addCalendarMinutes(c.start, c.minutes, normalizeCalendar(c.bh));
  if (c.kind === 'sla') return slaState(c.ticket, c.config, c.comments, c.now);
  throw new Error('unknown case ' + c.kind);
});
process.stdout.write(JSON.stringify(out));
