'use strict';
// No-show, herinneringen, nabericht met reviewlink en wachtlijst (demo-betaling, mail naar een bestand).
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, ok, sleep } = require('./helpers');
const { nowNL } = require('../src/slots');

const outbox = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ak-mail-')), 'outbox.jsonl');
const mails = () => (fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

(async () => {
  const S = await startServer({ SEED_DEMO: '0', MAIL_OUTBOX: outbox, REMINDER_INTERVAL_MS: '300' });
  const { j } = S;
  const sql = new DatabaseSync(path.join(S.dir, 'afspraakklaar.sqlite'));
  sql.exec('PRAGMA busy_timeout = 5000');
  try {
    const reg = async (email, salon) => { const r = await j('/api/auth/register', { method: 'POST', body: { salonName: salon, city: 'Utrecht', email, password: 'een-lang-wachtwoord' } }); return { slug: r.b.slug, h: { Cookie: r.h.get('set-cookie').split(';')[0] } }; };
    const A = await reg('a@example.nl', 'Salon Een'), B = await reg('b@example.nl', 'Salon Twee');
    const a = (p, o = {}) => j(p, { ...o, headers: A.h }), b = (p, o = {}) => j(p, { ...o, headers: B.h });
    const dA = (await a('/api/admin/data')).b;
    const svc = dA.services[0].id;
    assert.equal((await a('/api/admin/services/' + svc, { method: 'PUT', body: { name: 'Knippen', duration: 30, price: 2500, depositPercent: 0 } })).s, 200);
    const hours = {}; for (let d = 0; d < 7; d++) hours[d] = { open: '00:00', close: '23:45' };
    assert.equal((await a('/api/admin/hours', { method: 'PUT', body: { hours } })).s, 200);
    const book = (email, date, time, phone = '0612345678') => j(`/api/b/${A.slug}/bookings`, { method: 'POST', body: { serviceId: svc, date, time, name: 'Klant Test', email, phone } });
    const setAppt = (id, f) => sql.prepare(`UPDATE appointments SET ${Object.keys(f).map((k) => k + ' = ?').join(', ')} WHERE id = ?`).run(...Object.values(f), id);

    // ---- no-show ----
    const n1 = await book('noshow@example.nl', day(3), '10:00');
    assert.equal(n1.b.status, 'confirmed'); ok('zonder aanbetaling direct bevestigd');
    assert.equal((await a(`/api/admin/appointments/${n1.b.id}/noshow`, { method: 'POST', body: {} })).s, 409); ok('no-show vooraf geweigerd');
    setAppt(n1.b.id, { appt_date: day(-1) });
    assert.equal((await b(`/api/admin/appointments/${n1.b.id}/noshow`, { method: 'POST', body: {} })).s, 404); ok('andere kapper kan geen no-show zetten');
    assert.equal((await a(`/api/admin/appointments/${n1.b.id}/noshow`, { method: 'POST', body: {} })).s, 200);
    assert.equal((await a('/api/admin/data')).b.appointments.find((x) => x.id === n1.b.id).status, 'no_show'); ok('no-show gemarkeerd');
    const again = await book('NoShow@example.nl', day(4), '10:00');
    assert.equal(again.b.status, 'pending'); assert.equal(again.b.depositRequired, true);
    const appt = (await j('/api/bookings/' + again.b.id)).b; assert(appt.deposit >= 50 && appt.status === 'pending'); ok('klant met no-show moet aanbetalen (ook bij 0%)');
    assert.equal((await book('ander@example.nl', day(4), '11:00', '0655555555')).b.status, 'confirmed');
    assert.equal((await book('x@example.nl', day(4), '12:00', '0612345678')).b.status, 'pending'); ok('ook herkend op telefoonnummer; andere klant niet');
    assert.equal((await a(`/api/admin/appointments/${n1.b.id}/undo-noshow`, { method: 'POST', body: {} })).s, 200);
    assert.equal((await book('noshow@example.nl', day(5), '10:00', '0699999999')).b.status, 'confirmed'); ok('no-show ongedaan maken');

    // ---- herinneringen en nabericht ----
    assert.equal((await a('/api/admin/settings', { method: 'PUT', body: { reviewUrl: 'http://x.nl' } })).s, 400);
    assert.equal((await a('/api/admin/settings', { method: 'PUT', body: { reviewUrl: 'javascript:alert(1)' } })).s, 400);
    assert.equal((await a('/api/admin/settings', { method: 'PUT', body: { reviewUrl: 'https://g.page/r/abc/review' } })).s, 200);
    assert.equal((await a('/api/admin/data')).b.settings.reviewUrl, 'https://g.page/r/abc/review'); ok('reviewlink opslaan en valideren');
    const old = Date.now() - 5 * 86400000;
    const now = nowNL();
    const nl = (n) => new Date(Date.parse(now.date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    // Ver in de toekomst boeken en daarna in een keer verplaatsen, zodat de job er niet tussendoor komt.
    const far = async (email, phone, f) => { const x = await book(email, day(20), '09:00', phone); setAppt(x.b.id, { created_at: old, ...f }); return x; };
    const canR24 = now.minutes >= 10, soon = now.minutes + 40, canR1 = soon < 1400;
    if (canR24) await far('r24@example.nl', '0610000001', { appt_date: nl(1), start_time: hhmm(now.minutes - 10), end_time: hhmm(now.minutes + 20) });
    if (canR1) await far('r1@example.nl', '0610000002', { appt_date: now.date, start_time: hhmm(soon), end_time: hhmm(soon + 30) });
    await far('fu@example.nl', '0610000003', { appt_date: nl(-1), start_time: '10:00', end_time: '10:30' });
    await sleep(2500);
    const got = mails();
    const to = (e) => got.filter((m) => m.to === e);
    if (canR24) { assert.equal(to('r24@example.nl').length, 1); assert(/morgen/.test(to('r24@example.nl')[0].subject)); } ok('herinnering 24 uur ervoor verstuurd');
    if (canR1) { assert.equal(to('r1@example.nl').length, 1); assert(/over een uur/.test(to('r1@example.nl')[0].subject)); ok('herinnering 1 uur ervoor verstuurd'); }
    assert.equal(to('fu@example.nl').length, 1); assert(to('fu@example.nl')[0].text.includes('https://g.page/r/abc/review')); ok('nabericht met reviewlink verstuurd');
    assert.equal(to('ander@example.nl').length, 0); ok('geen herinnering te vroeg');
    await sleep(1500);
    assert.equal(mails().length, got.length); ok('niets dubbel verstuurd (vlag in de database)');
    assert(!got.some((m) => /\u2014/.test(m.text + m.subject))); 

    // ---- wachtlijst ----
    const closed = {}; for (let d = 0; d < 7; d++) closed[d] = null;
    assert.equal((await a('/api/admin/hours', { method: 'PUT', body: { hours: closed } })).s, 200);
    const w = (extra = {}) => j(`/api/b/${A.slug}/waitlist`, { method: 'POST', body: { serviceId: svc, date: day(6), name: 'Wacht Een', email: 'w1@example.nl', phone: '0612345670', ...extra } });
    assert.equal((await w()).s, 201);
    assert.equal((await w()).s, 409);
    assert.equal((await w({ email: 'geen' })).s, 400);
    assert.equal((await w({ date: day(-3) })).s, 400);
    assert.equal((await w({ name: 'Wacht Twee', email: 'w2@example.nl' })).s, 201); ok('aanmelden op de wachtlijst (dubbel en ongeldig geweigerd)');
    assert.equal((await a('/api/admin/data')).b.waitlist.length, 2); assert.equal((await b('/api/admin/data')).b.waitlist.length, 0); ok('wachtlijst per salon gescheiden');
    assert.equal((await a('/api/admin/waitlist/invite', { method: 'POST', body: { serviceId: svc, date: day(6) } })).b.invited, 'Wacht Een');
    const inv = mails().filter((m) => m.to === 'w1@example.nl');
    assert.equal(inv.length, 1); assert(inv[0].text.includes(`/b/${A.slug}?dienst=${svc}&datum=${day(6)}`)); ok('eerste uitgenodigd met boeklink');
    assert.equal((await a('/api/admin/waitlist/invite', { method: 'POST', body: { serviceId: svc, date: day(6) } })).b.invited, 'Wacht Twee');
    assert.equal((await a('/api/admin/waitlist/invite', { method: 'POST', body: { serviceId: svc, date: day(6) } })).s, 404); ok('daarna de volgende, dan leeg');
    assert.equal((await b('/api/admin/waitlist/invite', { method: 'POST', body: { serviceId: svc, date: day(6) } })).s, 400);
    assert.equal((await a('/api/admin/hours', { method: 'PUT', body: { hours } })).s, 200);
    assert.equal((await w({ email: 'w3@example.nl' })).s, 409); ok('wachtlijst alleen als er geen vrije tijden zijn');
    console.log('features: alles ok');
  } catch (e) { console.error(e); console.error(S.log); process.exitCode = 1; }
  finally { S.stop(); }
})();
