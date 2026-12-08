'use strict';
// Integratietest: start de server met een tijdelijke datamap en test de belangrijkste flows.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const PORT = 3900 + Math.floor(Math.random() * 90);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-'));
const base = 'http://127.0.0.1:' + PORT;
const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_PASSWORD: 'geheim', BOOKING_RATE_LIMIT: '30' } });
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
const j = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) }, body: o.body && JSON.stringify(o.body) }); let b = null; try { b = await r.json(); } catch {} return { s: r.status, b, h: r.headers }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (n) => console.log('  ok  ' + n);

(async () => {
  for (let i = 0; i < 30; i++) { try { await fetch(base); break; } catch { await sleep(100); } }
  const biz = (await j('/api/b/demo-barbershop')).b;
  assert.equal(biz.services.length, 4); ok('bedrijf + diensten');
  let date, slots;
  for (let i = 1; i < 14 && !(slots && slots.length > 8); i++) {
    const d = new Date(Date.now() + i * 86400000).toISOString().slice(0, 10);
    slots = (await j(`/api/b/demo-barbershop/slots?service=s1&date=${d}`)).b.slots; date = d;
  }
  assert(slots.length > 8); ok('vrije tijden gevonden op ' + date);
  const body = (time, extra = {}) => ({ serviceId: 's1', date, time, name: 'Jan Test', email: 'jan@example.nl', phone: '06 12345678', ...extra });
  const post = (b) => j('/api/b/demo-barbershop/bookings', { method: 'POST', body: b });
  const slotsNow = async () => (await j(`/api/b/demo-barbershop/slots?service=s1&date=${date}`)).b.slots;

  const r1 = await post(body(slots[0]));
  assert.equal(r1.s, 201); assert.match(r1.b.next, /^\/pay\//); ok('boeking aangemaakt (wacht op betaling)');
  assert.equal((await post(body(slots[0], { email: 'piet@example.nl' }))).s, 409); ok('dubbele boeking zelfde tijd geweigerd (409)');
  assert.equal((await post(body(slots[1]))).s, 409); ok('overlappende tijd geweigerd');
  const par = await Promise.all([post(body(slots[4], { name: 'A A' })), post(body(slots[4], { name: 'B B' }))]);
  assert.deepEqual(par.map((x) => x.s).sort(), [201, 409]); ok('gelijktijdige boekingen: precies één geslaagd');

  assert.equal((await post(body(slots[6], { email: 'geen-email' }))).s, 400);
  assert.equal((await post(body(slots[6], { name: '<script>' }))).s, 400);
  assert.equal((await post(body(slots[6], { phone: 'abc' }))).s, 400);
  assert.equal((await post(body(slots[6], { serviceId: 'nope' }))).s, 400);
  assert.equal((await post(body('03:00'))).s, 409);
  assert.equal((await post(body(slots[6], { date: '2020-01-01' }))).s, 409);
  assert.equal((await post(body(slots[6], { date: '2020-13-45' }))).s, 400); ok('validatie server-side');

  const id = r1.b.id;
  assert.equal((await j('/api/bookings/' + id)).b.status, 'pending');
  assert.equal((await j('/api/pay/' + id, { method: 'POST', body: { result: 'paid' } })).b.status, 'confirmed');
  assert.equal((await j('/api/bookings/' + id)).b.status, 'confirmed'); ok('demo-betaling bevestigt afspraak');
  assert.equal((await j('/api/pay/' + id, { method: 'POST', body: { result: 'paid' } })).s, 409); ok('niet dubbel betalen');
  assert(!(await slotsNow()).includes(slots[0])); ok('bezette tijd niet meer in aanbod');

  assert.equal((await j('/api/admin/data')).s, 401);
  assert.equal((await j('/api/admin/login', { method: 'POST', body: { password: 'demo' } })).s, 401);
  const login = await j('/api/admin/login', { method: 'POST', body: { password: 'geheim' } });
  assert.equal(login.s, 200);
  const ck = login.h.get('set-cookie'); assert(/HttpOnly/.test(ck) && /SameSite=Strict/.test(ck)); ok('login + cookie HttpOnly/SameSite');
  const cookie = ck.split(';')[0];
  const adm = (p, o = {}) => j(p, { ...o, headers: { Cookie: cookie } });
  const d = await adm('/api/admin/data'); assert.equal(d.s, 200); assert(d.b.appointments.length >= 1);
  assert.equal((await adm('/api/admin/services', { method: 'POST', body: { name: 'Test', duration: 10, price: 1000, depositPercent: 50 } })).s, 201);
  assert.equal((await adm('/api/admin/services', { method: 'POST', body: { name: 'X', duration: 7, price: 1, depositPercent: 500 } })).s, 400);
  assert.equal((await adm('/api/admin/hours', { method: 'PUT', body: { hours: { 1: { open: '18:00', close: '09:00' } } } })).s, 400); ok('dashboard: diensten/uren beheren + validatie');
  await adm(`/api/admin/appointments/${id}/cancel`, { method: 'POST', body: {} });
  assert((await slotsNow()).includes(slots[0])); ok('annuleren geeft tijd weer vrij');

  assert((await (await fetch(base + '/b/demo-barbershop')).text()).includes('booking.js'));
  assert.equal((await fetch(base + '/b/bestaat-niet')).status, 404);
  assert.equal((await fetch(base + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(base + '/css/style.css')).status, 200); ok('statische routes + path traversal geblokkeerd');

  let limited = false; for (let i = 0; i < 40; i++) if ((await post(body(slots[6], { email: 'x' }))).s === 429) limited = true;
  assert(limited); ok('rate limiting (429)');
  assert(!/Error|Fout/.test(log), 'serverlog bevat fouten:\n' + log); ok('geen serverfouten');
  console.log('ALLE TESTS GESLAAGD');
})().catch((e) => { console.error('FAAL', e.message, '\n', log); process.exitCode = 1; }).finally(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
