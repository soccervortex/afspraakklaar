'use strict';
const TZ = 'Europe/Amsterdam';
const STEP = 15; // minuten
const MAX_DAYS_AHEAD = 90;
const BLOCKING = new Set(['pending', 'confirmed']);

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

function nowNL() {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date())) parts[p.type] = p.value;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const weekday = (s) => new Date(s + 'T00:00:00Z').getUTCDay();

// Geeft beschikbare starttijden ("HH:MM") voor een dienst op een datum.
// `appointments` zijn de afspraken van dit bedrijf op die datum (velden start/end/status).
function availableSlots(business, appointments, service, date) {
  if (!validDate(date)) return [];
  const now = nowNL();
  const diff = dayDiff(now.date, date);
  if (diff < 0 || diff > MAX_DAYS_AHEAD) return [];
  const h = business.hours[weekday(date)];
  if (!h) return [];
  const open = toMin(h.open), close = toMin(h.close);
  const busy = appointments
    .filter((a) => BLOCKING.has(a.status))
    .map((a) => [toMin(a.start), toMin(a.end)]);
  const out = [];
  for (let s = open; s + service.duration <= close; s += STEP) {
    if (diff === 0 && s < now.minutes + 30) continue; // minimaal 30 min vooruit
    const e = s + service.duration;
    if (busy.some(([bs, be]) => s < be && bs < e)) continue;
    out.push(fromMin(s));
  }
  return out;
}

module.exports = { BLOCKING, availableSlots, validDate, toMin, fromMin, nowNL, MAX_DAYS_AHEAD };
