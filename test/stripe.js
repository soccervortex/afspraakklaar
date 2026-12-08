'use strict';
// Stripe-test tegen een nagebouwde Stripe-API (geen netwerk, geen echte sleutels).
const http = require('http'), crypto = require('crypto'), assert = require('assert');
const { startServer, ok, findDate } = require('./helpers');

const WHSEC = 'whsec_testgeheim', CONNECT_WHSEC = 'whsec_koppelgeheim';
const sessions = {}; const refunds = []; const accounts = {}; const subs = {}; let lastCreate = null;
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const send = (o, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== 'Bearer sk_test_fake') return send({ error: { message: 'bad key' } }, 401);
    const f = Object.fromEntries(new URLSearchParams(b));
    const as = req.headers['stripe-account'] || null; // namens welke salon
    if (req.method === 'POST' && req.url === '/v1/accounts') {
      const id = 'acct_salon' + (Object.keys(accounts).length + 1);
      accounts[id] = { id, type: f.type, charges_enabled: false };
      return send(accounts[id]);
    }
    if (req.method === 'POST' && req.url === '/v1/account_links') return send({ url: 'https://connect.stripe.test/' + f.account });
    let acc;
    if (req.method === 'GET' && (acc = req.url.match(/^\/v1\/accounts\/(.+)$/))) return send(accounts[acc[1]]);
    if (req.method === 'GET' && (acc = req.url.match(/^\/v1\/subscriptions\/(.+)$/))) return send(subs[acc[1]]);
    if (req.method === 'POST' && req.url === '/v1/checkout/sessions' && f.mode === 'subscription') {
      const id = 'cs_sub_' + crypto.randomBytes(4).toString('hex');
      sessions[id] = { id, object: 'checkout.session', mode: 'subscription', url: 'https://checkout.stripe.test/' + id, status: 'open', as, price: Number(f['line_items[0][price_data][unit_amount]']), interval: f['line_items[0][price_data][recurring][interval]'], client_reference_id: f.client_reference_id, metadata: { salon: f['metadata[salon]'] } };
      return send(sessions[id]);
    }
    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      lastCreate = { ...f, as };
      const id = 'cs_test_' + crypto.randomBytes(6).toString('hex');
      sessions[id] = { id, as, object: 'checkout.session', mode: 'payment', url: 'https://checkout.stripe.test/' + id, payment_status: 'unpaid', amount_total: Number(f['line_items[0][price_data][unit_amount]']), currency: 'eur', client_reference_id: f.client_reference_id, metadata: { booking_id: f['metadata[booking_id]'] }, payment_intent: 'pi_' + id };
      return send(sessions[id]);
    }
    let m;
    if (req.method === 'GET' && (m = req.url.match(/^\/v1\/checkout\/sessions\/(.+)$/))) return sessions[m[1]] && sessions[m[1]].as === as ? send(sessions[m[1]]) : send({ error: { message: 'nope' } }, 404);
    if (req.method === 'POST' && req.url === '/v1/refunds') { refunds.push({ ...f, as }); return send({ id: 're_1' }); }
    send({ error: { message: 'onbekend' } }, 404);
  });
});

(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const S = await startServer({ STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_CONNECT_WEBHOOK_SECRET: CONNECT_WHSEC, STRIPE_API_BASE: 'http://127.0.0.1:' + fake.address().port, BASE_URL: 'https://afspraak.example.nl' });
  const { j } = S;
  const hook = (event, { sig, ts } = {}) => {
    const raw = JSON.stringify(event); const t = ts || Math.floor(Date.now() / 1000);
    const v1 = sig || crypto.createHmac('sha256', event.account ? CONNECT_WHSEC : WHSEC).update(t + '.' + raw).digest('hex');
    return j('/api/webhooks/stripe', { method: 'POST', body: raw, headers: { 'Stripe-Signature': `t=${t},v1=${v1}` } });
  };
  const evt = (type, id, paid = true) => ({ id: 'evt_' + crypto.randomBytes(4).toString('hex'), type, account: sessions[id].as, data: { object: { ...sessions[id], payment_status: paid ? 'paid' : 'unpaid' } } });
  try {
    assert(/betaalprovider: stripe, testmodus/.test(S.log)); ok('start in Stripe-testmodus');
    const reg = await j('/api/auth/register', { method: 'POST', body: { salonName: 'Knip & Co', city: 'Zwolle', email: 'k@example.nl', password: 'een-lang-wachtwoord' } });
    const slug = reg.b.slug; const cookie = { Cookie: reg.h.get('set-cookie').split(';')[0] };
    const biz = (await j('/api/b/' + slug)).b; assert.equal(biz.demo, false); ok('echte salon: geen demo-banner');
    const svc = biz.services[0];
    const { date, slots } = await findDate(S, slug, svc.id);
    const book = (time, email = 'klant@example.nl') => j(`/api/b/${slug}/bookings`, { method: 'POST', body: { serviceId: svc.id, date, time, name: 'Klant Een', email, phone: '0612345678' } });
    const admin = (p, method = 'POST') => j(p, { method, headers: cookie, body: method === 'GET' ? undefined : {} });
    const billing = async () => (await admin('/api/admin/data', 'GET')).b.billing;

    // zonder abonnement en zonder eigen Stripe: geen boekingen, geen geld naar wie dan ook
    assert.equal(biz.bookable, false); assert.equal((await book(slots[0])).s, 409); assert.equal(lastCreate, null); ok('zonder abonnement en koppeling kan niemand boeken of betalen');
    assert.equal((await j('/api/admin/stripe/connect', { method: 'POST', body: {} })).s, 401); ok('koppelen kan alleen ingelogd');

    // abonnement: loopt via het platform zelf
    const sub = await admin('/api/admin/stripe/subscribe'); const subSession = sessions[sub.b.url.split('/').pop()];
    assert.equal(subSession.as, null); assert.equal(subSession.price, 3509); assert.equal(subSession.interval, 'month'); ok('abonnement van de salon gaat naar het platform, per maand');
    assert.equal((await billing()).subscribed, false);
    // een salon die in zijn eigen account een abonnement nabootst, krijgt niets
    await hook({ id: 'evt_nep', type: 'checkout.session.completed', account: 'acct_vreemd', data: { object: { ...subSession, subscription: 'sub_nep', customer: 'cus_nep' } } });
    assert.equal((await billing()).subscribed, false); ok('nagebootst abonnement vanuit een gekoppeld account telt niet');
    subs.sub_1 = { id: 'sub_1', status: 'active' };
    Object.assign(subSession, { status: 'complete', subscription: 'sub_1', customer: 'cus_1' });
    assert.equal((await hook({ id: 'evt_s', type: 'checkout.session.completed', data: { object: subSession } })).s, 200);
    assert.equal((await billing()).subscribed, true); ok('abonnement actief na betaling');

    // eigen Stripe-account koppelen
    const link = await admin('/api/admin/stripe/connect'); const account = link.b.url.split('/').pop();
    assert.equal(accounts[account].type, 'standard'); assert.equal((await billing()).ready, false); assert.equal((await book(slots[0])).s, 409); ok('onafgemaakte koppeling neemt nog geen geld aan');
    accounts[account].charges_enabled = true;
    assert.equal((await billing()).ready, true); assert.equal((await j('/api/b/' + slug)).b.bookable, true); ok('na onboarding bij Stripe kan de salon boeken');
    assert.equal((await admin('/api/admin/stripe/connect')).b.url, link.b.url); ok('opnieuw koppelen maakt geen tweede account');

    const b1 = await book(slots[0]);
    assert.equal(lastCreate.as, account); assert(!Object.keys(lastCreate).some((k) => k.includes('transfer_data'))); assert.equal(lastCreate['branding_settings[display_name]'], 'Knip & Co'); ok('aanbetaling komt rechtstreeks op het account van de salon, onder zijn naam');
    assert.equal(b1.s, 201); assert.match(b1.b.next, /^https:\/\/checkout\.stripe\.test\/cs_test_/);
    assert(!lastCreate['payment_method_types[0]']); assert.equal(lastCreate.mode, 'payment'); assert.equal(lastCreate['line_items[0][price_data][currency]'], 'eur');
    assert.equal(Number(lastCreate['line_items[0][price_data][unit_amount]']), svc.deposit);
    assert.equal(lastCreate.success_url, `https://afspraak.example.nl/b/${slug}?bevestiging=${b1.b.id}`);
    assert.equal(lastCreate['branding_settings[background_color]'], '#28292e'); assert.equal(lastCreate['branding_settings[button_color]'], '#166afe');
    ok('Checkout-sessie met iDEAL, EUR, juist bedrag en terugkeer-URL');
    const sid1 = b1.b.next.split('/').pop();
    const st = (await j('/api/bookings/' + b1.b.id)).b; assert.equal(st.status, 'pending'); assert.equal(st.payUrl, b1.b.next); assert.equal(st.demo, false); ok('wacht op betaling, payUrl beschikbaar');
    assert.equal((await j('/api/pay/' + b1.b.id, { method: 'POST', body: { result: 'paid' } })).s, 404); ok('demo-betaalroute werkt niet voor Stripe-afspraak');

    // webhook: handtekening
    assert.equal((await hook(evt('checkout.session.completed', sid1), { sig: 'ab'.repeat(32) })).s, 400);
    assert.equal((await hook(evt('checkout.session.completed', sid1), { ts: Math.floor(Date.now() / 1000) - 3600 })).s, 400);
    assert.equal((await j('/api/webhooks/stripe', { method: 'POST', body: '{}' })).s, 400);
    assert.equal((await j('/api/bookings/' + b1.b.id)).b.status, 'pending'); ok('webhook met foute/oude/ontbrekende handtekening geweigerd');
    // ongepaid event bevestigt niet
    assert.equal((await hook(evt('checkout.session.completed', sid1, false))).s, 200);
    assert.equal((await j('/api/bookings/' + b1.b.id)).b.status, 'pending');
    // betaald
    sessions[sid1].payment_status = 'paid';
    const h = await hook(evt('checkout.session.completed', sid1)); assert.equal(h.s, 200);
    assert.equal((await j('/api/bookings/' + b1.b.id)).b.status, 'confirmed');
    assert.equal((await hook(evt('checkout.session.completed', sid1))).s, 200); assert.equal((await j('/api/bookings/' + b1.b.id)).b.status, 'confirmed'); ok('webhook bevestigt betaalde boeking (idempotent)');
    const ad = (await j('/api/admin/data', { headers: cookie })).b;
    assert.equal(ad.appointments[0].status, 'confirmed'); assert.equal(ad.demo, false); assert.equal(ad.stripeTest, true); ok('dashboard toont bevestigde afspraak');

    // terugkeer zonder webhook: sessie wordt opgevraagd
    const b2 = await book(slots[4]); const sid2 = b2.b.next.split('/').pop();
    assert.equal((await j('/api/bookings/' + b2.b.id)).b.status, 'pending');
    sessions[sid2].payment_status = 'paid';
    assert.equal((await j('/api/bookings/' + b2.b.id)).b.status, 'confirmed'); ok('terugkeer van Stripe bevestigt ook zonder webhook');

    // verlopen sessie via webhook geeft tijd vrij
    const b3 = await book(slots[8]); const sid3 = b3.b.next.split('/').pop();
    assert.equal((await hook(evt('checkout.session.expired', sid3, false))).s, 200);
    assert.equal((await j('/api/bookings/' + b3.b.id)).b.status, 'expired');
    assert((await j(`/api/b/${slug}/slots?service=${svc.id}&date=${date}`)).b.slots.includes(slots[8])); ok('expired-event geeft tijd weer vrij');

    // late betaling: tijd nog vrij => herstel; tijd vergeven => terugbetaling
    sessions[sid3].payment_status = 'paid';
    assert.equal((await hook(evt('checkout.session.completed', sid3))).s, 200);
    assert.equal((await j('/api/bookings/' + b3.b.id)).b.status, 'confirmed'); ok('late betaling met vrije tijd: afspraak hersteld');
    const b4 = await book(slots[12]); const sid4 = b4.b.next.split('/').pop();
    assert.equal((await hook(evt('checkout.session.expired', sid4, false))).s, 200);
    const b5 = await book(slots[12], 'ander@example.nl'); assert.equal(b5.s, 201);
    sessions[sid4].payment_status = 'paid';
    assert.equal((await hook(evt('checkout.session.completed', sid4))).s, 200);
    assert.equal((await j('/api/bookings/' + b4.b.id)).b.status, 'cancelled'); assert.equal(refunds.length, 1); assert.equal(refunds[0].payment_intent, 'pi_' + sid4); assert.equal(refunds[0].as, account); ok('late betaling met vergeven tijd: automatisch terugbetaald');

    // bedrag klopt niet => niet bevestigen
    const b6 = await book(slots[16]); const sid6 = b6.b.next.split('/').pop();
    sessions[sid6].payment_status = 'paid'; sessions[sid6].amount_total = 1;
    await hook(evt('checkout.session.completed', sid6));
    assert.equal((await j('/api/bookings/' + b6.b.id)).b.status, 'pending'); ok('verkeerd bedrag wordt niet bevestigd');

    // demo-salon blijft nagebootst, ook met Stripe actief
    const demo = await j('/api/b/demo-barbershop/bookings', { method: 'POST', body: { serviceId: 's1', date, time: slots[0], name: 'Demo Klant', email: 'd@example.nl', phone: '0612345678' } });
    assert.match(demo.b.next, /^\/pay\//); ok('demo-salon gebruikt nooit echte betaling');
    // opzeggen: via het platform; een salon kan het niet zelf terugdraaien
    subs.sub_1.status = 'canceled';
    assert.equal((await hook({ id: 'evt_x', type: 'customer.subscription.deleted', data: { object: { object: 'subscription', id: 'sub_1', status: 'canceled' } } })).s, 200);
    await hook({ id: 'evt_y', type: 'customer.subscription.updated', account, data: { object: { object: 'subscription', id: 'sub_1', status: 'active' } } });
    assert.equal((await j('/api/b/' + slug)).b.bookable, false); assert.equal((await book(slots[2])).s, 409); ok('na opzeggen geen nieuwe boekingen');
    assert(!/sk_test|whsec_/.test(S.log), 'sleutel in log!'); ok('geen sleutels in serverlog');
    console.log('STRIPE-TESTS GESLAAGD');
  } catch (e) { console.error('FAAL', e.stack, '\n', S.log); process.exitCode = 1; } finally { S.stop(); fake.close(); }
})();
