'use strict';
// Integratietest (demo-betaling): boeken, accounts, sessies, isolatie tussen kappers.
// Draait op SQLite; met DATABASE_URL=postgres://... draait dezelfde test op PostgreSQL.
const assert = require('assert');
const { startServer, ok, findDate } = require('./helpers');

(async () => {
  const S = await startServer({ SEED_DEMO: '1' });
  const { j } = S;
  try {
    // ---- boeken met demo-betaling ----
    const biz = (await j('/api/b/demo-barbershop')).b;
    assert.equal(biz.services.length, 4); assert.equal(biz.demo, true); ok('demo-salon + diensten (demo-betaling actief)');
    const { date, slots } = await findDate(S, 'demo-barbershop', 's1');
    const body = (time, extra = {}) => ({ serviceId: 's1', date, time, name: 'Jan Test', email: 'jan@example.nl', phone: '06 12345678', ...extra });
    const post = (b) => j('/api/b/demo-barbershop/bookings', { method: 'POST', body: b });
    const slotsNow = async () => (await j(`/api/b/demo-barbershop/slots?service=s1&date=${date}`)).b.slots;
    const r1 = await post(body(slots[0]));
    assert.equal(r1.s, 201); assert.match(r1.b.next, /^\/pay\//); ok('boeking aangemaakt (wacht op betaling)');
    assert.equal((await post(body(slots[0], { email: 'piet@example.nl' }))).s, 409); ok('dubbele boeking geweigerd (409)');
    assert.equal((await post(body(slots[1]))).s, 409); ok('overlappende tijd geweigerd');
    const par = await Promise.all([post(body(slots[4], { name: 'A A' })), post(body(slots[4], { name: 'B B' }))]);
    assert.deepEqual(par.map((x) => x.s).sort(), [201, 409]); ok('gelijktijdige boekingen: precies één geslaagd');
    assert.equal((await post(body(slots[6], { email: 'geen-email' }))).s, 400);
    assert.equal((await post(body(slots[6], { name: '<script>' }))).s, 400);
    assert.equal((await post(body(slots[6], { phone: 'abc' }))).s, 400);
    assert.equal((await post(body(slots[6], { serviceId: 'nope' }))).s, 400);
    assert.equal((await post(body('03:00'))).s, 409);
    assert.equal((await post(body(slots[6], { date: '2020-13-45' }))).s, 400); ok('validatie server-side');
    const id = r1.b.id;
    assert.equal((await j('/api/bookings/' + id)).b.status, 'pending');
    assert.equal((await j('/api/pay/' + id, { method: 'POST', body: { result: 'paid' } })).b.status, 'confirmed');
    assert.equal((await j('/api/pay/' + id, { method: 'POST', body: { result: 'paid' } })).s, 409); ok('demo-betaling bevestigt, niet dubbel');
    assert(!(await slotsNow()).includes(slots[0]));

    // ---- accounts ----
    assert.equal((await j('/api/admin/data')).s, 401); ok('dashboard zonder login = 401');
    const page = await (await fetch(S.base + '/dashboard')).text();
    const script = page.match(/src="(\/js\/dashboard\.js\?v=[a-f0-9]{10})"/);
    assert(script); assert.equal((await fetch(S.base + script[1])).status, 200); ok('scripts hebben een versie in hun adres');
    assert.equal((await j('/api/auth/login', { method: 'POST', body: { email: 'x@example.nl', password: 'demo' } })).s, 401);
    const reg = (email, salon, pw = 'een-lang-wachtwoord') => j('/api/auth/register', { method: 'POST', body: { salonName: salon, city: 'Utrecht', email, password: pw } });
    assert.equal((await reg('kort@example.nl', 'Kort', 'kort')).s, 400);
    assert.equal((await reg('geen-mail', 'Kort')).s, 400); ok('registratie valideert e-mail en wachtwoord (min. 10)');
    const A = await reg('Anna@Example.nl', 'Salon Ánna & Zo');
    assert.equal(A.s, 201); assert.equal(A.b.slug, 'salon-anna-zo');
    const ckA = A.h.get('set-cookie'); assert(/HttpOnly/.test(ckA) && /SameSite=Strict/.test(ckA));
    assert.equal((await reg('anna@example.nl', 'Anders')).s, 409); ok('registreren, slug, cookie HttpOnly/SameSite, dubbel e-mail geweigerd');
    const B = await reg('bob@example.nl', 'Salon Anna Zo');
    assert.equal(B.s, 201); assert.equal(B.b.slug, 'salon-anna-zo-2'); ok('slug-conflict krijgt suffix');
    const cA = { Cookie: ckA.split(';')[0] }, cB = { Cookie: B.h.get('set-cookie').split(';')[0] };
    const adm = (c) => (p, o = {}) => j(p, { ...o, headers: c });
    const a = adm(cA), b = adm(cB);
    const dA = (await a('/api/admin/data')).b, dB = (await b('/api/admin/data')).b;
    assert.equal(dA.business.slug, 'salon-anna-zo'); assert.equal(dB.business.slug, 'salon-anna-zo-2'); assert.equal(dA.user.email, 'anna@example.nl');
    assert.equal(dA.appointments.length, 0); ok('nieuwe salon met voorbeelddiensten');

    // ---- isolatie ----
    const dateA = (await findDate(S, 'salon-anna-zo', dA.services[0].id));
    const bk = await j('/api/b/salon-anna-zo/bookings', { method: 'POST', body: { serviceId: dA.services[0].id, date: dateA.date, time: dateA.slots[0], name: 'Klant Een', email: 'k@example.nl', phone: '0612345678' } });
    assert.equal(bk.s, 201);
    assert.equal((await a('/api/admin/data')).b.appointments.length, 1);
    assert.equal((await b('/api/admin/data')).b.appointments.length, 0); ok('kapper B ziet de afspraak van kapper A niet');
    assert.equal((await b(`/api/admin/appointments/${bk.b.id}/cancel`, { method: 'POST', body: {} })).s, 404);
    assert.equal((await j('/api/bookings/' + bk.b.id)).b.status, 'pending'); ok('kapper B kan afspraak van A niet annuleren');
    assert.equal((await b('/api/admin/services/' + dA.services[0].id, { method: 'PUT', body: { name: 'Gehackt', duration: 30, price: 100, depositPercent: 0 } })).s, 404);
    assert.equal((await b('/api/admin/services/' + dA.services[0].id, { method: 'DELETE' })).s, 404);
    assert.equal((await a('/api/admin/data')).b.services[0].name, dA.services[0].name); ok('kapper B kan diensten van A niet wijzigen of verwijderen');
    assert.equal((await b('/api/admin/hours', { method: 'PUT', body: { hours: { 1: { open: '10:00', close: '12:00' } } } })).s, 200);
    assert.equal((await a('/api/admin/data')).b.hours[1], null); ok('openingstijden per salon gescheiden');

    // ---- dashboard-beheer ----
    assert.equal((await a('/api/admin/services', { method: 'POST', body: { name: 'Test', duration: 10, price: 1000, depositPercent: 50 } })).s, 201);
    assert.equal((await a('/api/admin/services', { method: 'POST', body: { name: 'X', duration: 7, price: 1, depositPercent: 500 } })).s, 400);
    assert.equal((await a('/api/admin/services', { method: 'POST', body: { name: 'Klein', duration: 10, price: 100, depositPercent: 10 } })).s, 400); // aanbetaling 10 cent < 50 cent
    assert.equal((await a('/api/admin/hours', { method: 'PUT', body: { hours: { 1: { open: '18:00', close: '09:00' } } } })).s, 400); ok('diensten/uren beheren + validatie');
    assert.equal((await a(`/api/admin/appointments/${bk.b.id}/cancel`, { method: 'POST', body: {} })).s, 200);
    assert((await j(`/api/b/salon-anna-zo/slots?service=${dA.services[0].id}&date=${dateA.date}`)).b.slots.includes(dateA.slots[0])); ok('annuleren geeft tijd weer vrij');

    // ---- inloggen / uitloggen ----
    assert.equal((await j('/api/auth/login', { method: 'POST', body: { email: 'anna@example.nl', password: 'fout-wachtwoord!' } })).s, 401);
    const L = await j('/api/auth/login', { method: 'POST', body: { email: 'ANNA@example.nl', password: 'een-lang-wachtwoord' } });
    assert.equal(L.s, 200); const cL = { Cookie: L.h.get('set-cookie').split(';')[0] };
    assert.equal((await adm(cL)('/api/admin/data')).s, 200);
    assert.equal((await j('/api/auth/logout', { method: 'POST', body: {}, headers: cL })).s, 200);
    assert.equal((await adm(cL)('/api/admin/data')).s, 401); ok('inloggen (e-mail niet hoofdlettergevoelig), uitloggen maakt sessie ongeldig');
    assert.equal((await adm({ Cookie: 'sid=' + 'a'.repeat(64) })('/api/admin/data')).s, 401); ok('verzonnen sessie geweigerd');

    // ---- statisch ----
    assert((await (await fetch(S.base + '/b/demo-barbershop')).text()).includes('booking.js'));
    assert.equal((await fetch(S.base + '/b/bestaat-niet')).status, 404);
    assert.equal((await fetch(S.base + '/..%2fserver.js')).status, 404);
    assert.equal((await fetch(S.base + '/css/style.css')).status, 200); ok('statische routes + path traversal geblokkeerd');
    assert.equal((await j('/api/webhooks/stripe', { method: 'POST', body: {} })).s, 404); ok('webhook uit zonder Stripe-sleutel');

    // ---- rate limits ----
    let limited = false; for (let i = 0; i < 14; i++) if ((await j('/api/auth/login', { method: 'POST', body: { email: 'rl@example.nl', password: 'x' } })).s === 429) limited = true;
    assert(limited); ok('rate limiting inloggen (429)');
    assert(!/Error|Fout:/.test(S.log.replace(/Betaling aanmaken/g, '')), 'serverlog bevat fouten:\n' + S.log); ok('geen serverfouten');
    console.log('ALLE TESTS GESLAAGD');
  } catch (e) { console.error('FAAL', e.stack, '\n', S.log); process.exitCode = 1; } finally { S.stop(); }
})();
