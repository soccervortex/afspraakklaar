'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./src/store');
const auth = require('./src/auth');
const { BLOCKING, availableSlots, validDate, toMin, fromMin, nowNL } = require('./src/slots');
const seo = require('./src/seo');
const { getProvider, MIN_DEPOSIT_CENTS } = require('./src/payments');
const mail = require('./src/mail');
const reminders = require('./src/reminders');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const BOOK_LIMIT = Number(process.env.BOOKING_RATE_LIMIT) || 10; // pogingen per IP per 10 min
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const BASE_URL = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');
const PUBLIC = path.join(__dirname, 'public');
const SESSION_MS = 14 * 24 * 3600 * 1000;
const STATS_TOKEN = (process.env.STATS_TOKEN || '').trim(); // leeg = /api/stats uit
const provider = getProvider();
const mockProvider = require('./src/payments').mock;

// ---------- hulpfuncties ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};
const SEC_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY'
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
}
function json(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'X-Robots-Tag': 'noindex', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
const fail = (res, status, msg, extra = {}) => json(res, status, { error: msg, ...extra });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024) { reject(Object.assign(new Error('te groot'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
        resolve(v);
      } catch { reject(Object.assign(new Error('Ongeldige JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || 'onbekend';
}

// Simpele rate limiter (venster per sleutel, in geheugen).
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr);
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

// ---------- sessies (in de database; alleen de hash van het token wordt bewaard) ----------
function parseCookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}
async function currentUser(req) {
  const sid = parseCookies(req).sid;
  if (!sid || !/^[a-f0-9]{64}$/.test(sid)) return null;
  return store.sessionUser(auth.hashToken(sid));
}
function isHttps(req) { return BASE_URL.startsWith('https://') || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https'); }
function cookie(req, value, maxAge) {
  return `sid=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
}
function baseUrl(req) {
  if (BASE_URL) return BASE_URL;
  const proto = TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return proto + '://' + (req.headers.host || 'localhost:' + PORT);
}
async function startSession(req, userId) {
  const token = auth.newToken();
  await store.createSession(userId, auth.hashToken(token), SESSION_MS);
  return cookie(req, token, SESSION_MS / 1000);
}

// ---------- validatie ----------
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const noCtrl = (s) => !/[\u0000-\u001f\u007f<>]/.test(s);
function validName(s, min, max) { return s.length >= min && s.length <= max && noCtrl(s); }
function validEmail(s) { return s.length <= 120 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/.test(s); }
function validPhone(s) { return /^\+?[0-9][0-9 \-]{6,18}[0-9]$/.test(s) && s.replace(/\D/g, '').length >= 8 && s.replace(/\D/g, '').length <= 15; }
const validTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

const publicService = (s) => ({ id: s.id, name: s.name, duration: s.duration, price: s.price, depositPercent: s.depositPercent, deposit: depositOf(s) });
const depositOf = (s) => Math.round((s.price * s.depositPercent) / 100);
// Klant met een eerdere no-show: altijd aanbetalen, ook als de salon dat normaal uit heeft staan.
const NOSHOW_PERCENT = 30;
const noShowDeposit = (s) => (s.price >= MIN_DEPOSIT_CENTS ? Math.min(s.price, Math.max(MIN_DEPOSIT_CENTS, Math.round((s.price * NOSHOW_PERCENT) / 100))) : 0);
const validReviewUrl = (u) => u.length <= 300 && noCtrl(u) && /^https:\/\/[^\s/]+\.[^\s/]+/.test(u);

function parseService(b, existingIds) {
  const name = str(b.name);
  const duration = Number(b.duration), price = Number(b.price), pct = Number(b.depositPercent);
  if (!validName(name, 2, 60)) return { error: 'Naam moet 2 tot 60 tekens zijn.' };
  if (!Number.isInteger(duration) || duration < 5 || duration > 480 || duration % 5) return { error: 'Duur moet een veelvoud van 5 minuten zijn (5 t/m 480).' };
  if (!Number.isInteger(price) || price < 0 || price > 100000) return { error: 'Prijs in centen moet tussen 0 en 100000 liggen.' };
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) return { error: 'Aanbetaling moet een heel percentage van 0 t/m 100 zijn.' };
  const dep = Math.round((price * pct) / 100);
  if (dep > 0 && dep < MIN_DEPOSIT_CENTS) return { error: 'De aanbetaling moet 0 zijn of minimaal € 0,50 (minimum van iDEAL/Stripe).' };
  return { value: { name, duration, price, depositPercent: pct } };
}

function parseHours(h) {
  if (!h || typeof h !== 'object') return { error: 'Openingstijden ontbreken.' };
  const out = {};
  for (let d = 0; d < 7; d++) {
    const v = h[d];
    if (v === null || v === undefined || v.closed) { out[d] = null; continue; }
    if (!validTime(v.open) || !validTime(v.close) || toMin(v.open) >= toMin(v.close)) return { error: 'Ongeldige tijden voor dag ' + d + ': sluiting moet na opening liggen.' };
    out[d] = { open: v.open, close: v.close };
  }
  return { value: out };
}

// ---------- betalingen afhandelen ----------
const isDemoBusiness = (b) => !b.userId;                       // demo-salon: altijd nagebootste betaling
const providerFor = (b) => (isDemoBusiness(b) ? mockProvider : provider);

// Met Stripe actief boekt een echte salon pas als zijn abonnement loopt, en
// vraagt hij pas een aanbetaling als die op zijn eigen account kan komen.
const PAYING = new Set(['active', 'trialing', 'past_due']);
const billed = (b) => providerFor(b).name === 'stripe';
const subscribed = (b) => !billed(b) || PAYING.has(b.subStatus);
const canTakeDeposit = (b) => !billed(b) || !!(b.stripeAccount && b.stripeReady);
const bookable = (b, deposit) => subscribed(b) && (deposit === 0 || canTakeDeposit(b));
const NOT_YET = 'Online boeken is bij deze salon nog niet actief. Neem even contact op met de salon.';

// Vraagt bij Stripe na wat nog openstaat, zodat het ook klopt zonder webhook.
async function refreshBilling(b) {
  if (!billed(b)) return b;
  const changed = {};
  try {
    if (b.stripeAccount && !b.stripeReady) {
      const account = await provider.getAccount(b.stripeAccount);
      if (account.charges_enabled) changed.stripeReady = true;
    }
    if (b.subCheckout && !PAYING.has(b.subStatus)) {
      const s = await provider.getSession(b.subCheckout);
      if (s.status === 'complete' && s.subscription) Object.assign(changed, { subId: s.subscription, subCustomer: s.customer, subStatus: 'active', subCheckout: null });
    } else if (b.subId) {
      const status = (await provider.getSubscription(b.subId)).status;
      if (status && status !== b.subStatus) changed.subStatus = status;
    }
  } catch (e) { console.error('Stripe-status opvragen mislukt voor ' + b.slug + ':', e.message); }
  if (!Object.keys(changed).length) return b;
  await store.setBilling(b.slug, changed);
  return { ...b, ...changed };
}

const billingOf = (b) => ({
  needed: billed(b),
  priceCents: provider.priceCents || 0,
  subscribed: billed(b) && PAYING.has(b.subStatus),
  subscriptionStatus: b.subStatus || null,
  canManage: !!b.subCustomer,
  connected: !!b.stripeAccount,
  ready: b.stripeReady
});

// Zet een betaalde afspraak op 'confirmed'. Idempotent (webhook kan vaker komen).
// Is de reservering al verlopen, dan herstellen we hem als de tijd nog vrij is; anders volgt terugbetaling.
async function settlePaid(apptId, session) {
  const a0 = await store.getAppointment(apptId);
  if (!a0) return null;
  return store.withLock(a0.businessSlug, async () => {
    const a = await store.getAppointment(apptId);
    if (a.status === 'confirmed') return a;
    if (session && (session.amount_total !== a.deposit || String(session.currency).toLowerCase() !== 'eur')) {
      console.error('Betaalbedrag klopt niet voor afspraak ' + a.id + ' (' + session.amount_total + ' ' + session.currency + ' i.p.v. ' + a.deposit + ')');
      return a;
    }
    if (a.status === 'pending') { await store.setAppointmentStatus(a.id, 'confirmed'); return { ...a, status: 'confirmed' }; }
    if (a.status === 'expired') {
      const day = await store.appointmentsOnDate(a.businessSlug, a.date);
      const taken = day.some((x) => x.id !== a.id && BLOCKING.has(x.status) && toMin(a.start) < toMin(x.end) && toMin(x.start) < toMin(a.end));
      if (!taken) { await store.setAppointmentStatus(a.id, 'confirmed', { note: 'Betaald na verlopen reservering; tijd was nog vrij.' }); return { ...a, status: 'confirmed' }; }
    }
    // Geannuleerd, of de tijd is intussen vergeven: aanbetaling terugstorten.
    let note = 'Betaald, maar de afspraak kon niet meer doorgaan.';
    try {
      if (session && session.payment_intent && provider.refund) { await provider.refund(session.payment_intent, a.id, a.paymentAccount); note += ' Aanbetaling is teruggestort.'; }
      else note += ' Betaal handmatig terug via Stripe.';
    } catch (e) { console.error('Terugbetaling mislukt voor ' + a.id + ':', e.message); note += ' Terugbetaling MISLUKT: betaal handmatig terug via Stripe.'; }
    await store.setAppointmentStatus(a.id, 'cancelled', { note });
    return { ...a, status: 'cancelled' };
  });
}

// Over het abonnement mag alleen het platform zelf iets zeggen: een salon kan in
// zijn eigen account elk event nabouwen, en dat komt met `ev.account` binnen.
async function handlePlatformEvent(ev, o) {
  if (o.object === 'subscription') {
    const slug = await store.slugBySubscription(o.id);
    if (slug) await store.setBilling(slug, { subStatus: ev.type === 'customer.subscription.deleted' ? 'canceled' : o.status });
    return;
  }
  if (o.object === 'checkout.session' && o.mode === 'subscription' && ev.type === 'checkout.session.completed') {
    const b = await store.getBusiness(String((o.metadata && o.metadata.salon) || o.client_reference_id || ''));
    if (b && b.subCheckout === o.id) await store.setBilling(b.slug, { subId: o.subscription, subCustomer: o.customer, subStatus: 'active', subCheckout: null });
  }
}

async function handleStripeEvent(ev) {
  const s = ev.data && ev.data.object;
  if (!s) return;
  if (ev.type === 'account.updated' && ev.account) {
    const slug = await store.slugByStripeAccount(ev.account);
    if (slug) await store.setBilling(slug, { stripeReady: !!s.charges_enabled });
    return;
  }
  if (!ev.account && (s.object === 'subscription' || s.mode === 'subscription')) return handlePlatformEvent(ev, s);
  if (s.object !== 'checkout.session') return;
  const id = (s.metadata && s.metadata.booking_id) || s.client_reference_id;
  if (!/^[a-f0-9]{24}$/.test(id || '')) return;
  const a = await store.getAppointment(id);
  if (!a || a.paymentId !== s.id || (ev.account || null) !== (a.paymentAccount || null)) return; // onbekend of van een andere sessie of salon
  if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
    if (s.payment_status === 'paid') await settlePaid(id, s);
  } else if (ev.type === 'checkout.session.expired' || ev.type === 'checkout.session.async_payment_failed') {
    if (a.status === 'pending') await store.setAppointmentStatus(id, ev.type.endsWith('expired') ? 'expired' : 'cancelled');
  }
}

function readRaw(req, max = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('te groot'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------- API ----------
const apptPublic = (a) => ({ id: a.id, status: a.status, business: a.businessName, slug: a.businessSlug, service: a.serviceName, date: a.date, start: a.start, end: a.end, price: a.price, deposit: a.deposit, name: a.name, expiresAt: a.expiresAt, payUrl: a.paymentProvider === 'stripe' ? a.checkoutUrl : null, demo: a.paymentProvider !== 'stripe' });

async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  let r;

  // Stripe-webhook: ruwe body nodig voor de handtekening, daarom vóór JSON-parsing.
  if (p === '/api/webhooks/stripe' && m === 'POST') {
    if (provider.name !== 'stripe') return fail(res, 404, 'Niet beschikbaar.');
    if (!provider.hasWebhookSecret) return fail(res, 503, 'Webhook is niet geconfigureerd.');
    const raw = await readRaw(req);
    let ev;
    try { ev = provider.verifyWebhook(raw, req.headers['stripe-signature']); } catch (e) { return fail(res, e.status || 400, e.message); }
    await handleStripeEvent(ev); // bij een fout: 500, Stripe probeert het later opnieuw
    return json(res, 200, { received: true });
  }

  // ----- statistieken: alleen tellingen, achter een token uit STATS_TOKEN -----
  if (p === '/api/stats' && m === 'GET') {
    if (!STATS_TOKEN) return fail(res, 404, 'Niet beschikbaar.');
    const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
    const want = Buffer.from(STATS_TOKEN);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return fail(res, 401, 'Geen toegang.');
    return json(res, 200, await store.stats());
  }

  // ----- accounts -----
  if (p === '/api/auth/register' && m === 'POST') {
    if (limited('reg:' + clientIp(req), 5, 60 * 60e3)) return fail(res, 429, 'Te veel pogingen. Probeer het later opnieuw.');
    const body = await readBody(req);
    const salonName = str(body.salonName), city = str(body.city), email = str(body.email).toLowerCase(), password = typeof body.password === 'string' ? body.password : '';
    const errors = {};
    if (!validName(salonName, 2, 60)) errors.salonName = 'Vul de naam van je salon in (2 tot 60 tekens).';
    if (!validName(city, 2, 60)) errors.city = 'Vul je plaats in.';
    if (!validEmail(email)) errors.email = 'Vul een geldig e-mailadres in.';
    if (password.length < 10 || password.length > 128) errors.password = 'Kies een wachtwoord van minimaal 10 tekens.';
    if (Object.keys(errors).length) return fail(res, 400, 'Controleer de ingevulde gegevens.', { fields: errors });
    let created;
    try { created = await store.registerUser({ email, passwordHash: await auth.hashPassword(password), salonName, city }); }
    catch (e) { if (e.code === 'EMAIL_TAKEN') return fail(res, 409, 'Er bestaat al een account met dit e-mailadres.', { fields: { email: 'Dit e-mailadres is al in gebruik.' } }); throw e; }
    return json(res, 201, { ok: true, slug: created.slug }, { 'Set-Cookie': await startSession(req, created.id) });
  }
  if (p === '/api/auth/login' && m === 'POST') {
    const body = await readBody(req);
    const email = str(body.email).toLowerCase();
    if (limited('login:' + clientIp(req), 10, 15 * 60e3) || limited('loginmail:' + email, 10, 15 * 60e3)) return fail(res, 429, 'Te veel inlogpogingen. Wacht even.');
    const pw = typeof body.password === 'string' ? body.password.slice(0, 256) : '';
    const user = validEmail(email) ? await store.findUserByEmail(email) : null;
    if (!user) { await auth.dummyVerify(pw); return fail(res, 401, 'E-mailadres of wachtwoord klopt niet.'); }
    if (!(await auth.verifyPassword(pw, user.password_hash))) return fail(res, 401, 'E-mailadres of wachtwoord klopt niet.');
    return json(res, 200, { ok: true }, { 'Set-Cookie': await startSession(req, user.id) });
  }
  if (p === '/api/auth/logout' && m === 'POST') {
    const sid = parseCookies(req).sid; if (sid && /^[a-f0-9]{64}$/.test(sid)) await store.deleteSession(auth.hashToken(sid));
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) });
  }

  // ----- publiek: boeken -----
  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})$/)) && m === 'GET') {
    const b = await store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    return json(res, 200, { slug: b.slug, name: b.name, city: b.city, description: b.description, services: b.services.map(publicService), hours: b.hours, today: nowNL().date, demo: providerFor(b).name === 'mock', bookable: subscribed(b) && b.services.some((s) => bookable(b, depositOf(s))) });
  }

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})\/slots$/)) && m === 'GET') {
    const b = await store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    const svc = b.services.find((s) => s.id === url.searchParams.get('service'));
    const date = url.searchParams.get('date');
    if (!svc) return fail(res, 400, 'Kies een geldige dienst.');
    if (!validDate(date)) return fail(res, 400, 'Kies een geldige datum.');
    return json(res, 200, { date, slots: availableSlots(b, await store.appointmentsOnDate(b.slug, date), svc, date) });
  }

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})\/bookings$/)) && m === 'POST') {
    if (limited('book:' + clientIp(req), BOOK_LIMIT, 10 * 60e3)) return fail(res, 429, 'Te veel pogingen. Probeer het over een paar minuten opnieuw.');
    const body = await readBody(req);
    const b = await store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    const svc = b.services.find((s) => s.id === body.serviceId);
    const name = str(body.name), email = str(body.email).toLowerCase(), phone = str(body.phone);
    const errors = {};
    if (!svc) errors.serviceId = 'Kies een dienst.';
    if (!validDate(body.date)) errors.date = 'Kies een geldige datum.';
    if (!validTime(body.time)) errors.time = 'Kies een tijd.';
    if (!validName(name, 2, 80)) errors.name = 'Vul je naam in (2 tot 80 tekens, geen < of >).';
    if (!validEmail(email)) errors.email = 'Vul een geldig e-mailadres in.';
    if (!validPhone(phone)) errors.phone = 'Vul een geldig telefoonnummer in.';
    if (Object.keys(errors).length) return fail(res, 400, 'Controleer de ingevulde gegevens.', { fields: errors });

    const prov = providerFor(b);
    let deposit = depositOf(svc);
    if (deposit === 0 && await store.hasNoShow(b.slug, email, phone)) deposit = noShowDeposit(svc);
    if (!bookable(b, deposit)) return fail(res, 409, NOT_YET);
    const id = store.newId();
    // Controle + reservering onder een slot per salon => geen dubbele boeking.
    const appt = await store.withLock(b.slug, async () => {
      if (!availableSlots(b, await store.appointmentsOnDate(b.slug, body.date), svc, body.date).includes(body.time)) return null;
      const a = {
        id, businessSlug: b.slug, serviceId: svc.id, serviceName: svc.name, duration: svc.duration, price: svc.price, deposit,
        date: body.date, start: body.time, end: fromMin(toMin(body.time) + svc.duration),
        name, email, phone, status: deposit > 0 ? 'pending' : 'confirmed',
        createdAt: Date.now(), expiresAt: Date.now() + (deposit > 0 ? prov.pendingMinutes : 10) * 60e3,
        paymentProvider: deposit > 0 ? prov.name : null
      };
      await store.insertAppointment(a);
      return a;
    });
    if (!appt) return fail(res, 409, 'Deze tijd is helaas niet meer beschikbaar. Kies een andere tijd.');

    const done = `${baseUrl(req)}/b/${b.slug}?bevestiging=${id}`;
    if (deposit === 0) return json(res, 201, { id, status: 'confirmed', next: `/b/${b.slug}?bevestiging=${id}` });
    try {
      const pay = await prov.createPayment({ bookingId: id, amountCents: deposit, description: `Aanbetaling ${svc.name} bij ${b.name}`, successUrl: done, cancelUrl: done, customerEmail: email, account: b.stripeAccount, salonName: b.name });
      await store.setAppointmentPayment(id, pay.providerId, pay.checkoutUrl, prov.name === 'stripe' ? b.stripeAccount : null);
      return json(res, 201, { id, status: 'pending', next: pay.checkoutUrl, depositRequired: deposit > depositOf(svc) });
    } catch (e) {
      await store.setAppointmentStatus(id, 'cancelled');
      console.error('Betaling aanmaken mislukt:', e.message);
      return fail(res, 502, 'Betaling starten is mislukt. Probeer het later opnieuw.');
    }
  }

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})\/waitlist$/)) && m === 'POST') {
    if (limited('wait:' + clientIp(req), 10, 60 * 60e3)) return fail(res, 429, 'Te veel pogingen. Probeer het later opnieuw.');
    const body = await readBody(req);
    const b = await store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    const svc = b.services.find((s) => s.id === body.serviceId);
    const name = str(body.name), email = str(body.email).toLowerCase(), phone = str(body.phone);
    const errors = {};
    if (!svc) errors.serviceId = 'Kies een dienst.';
    if (!validDate(body.date) || body.date < nowNL().date) errors.date = 'Kies een geldige datum.';
    if (!validName(name, 2, 80)) errors.name = 'Vul je naam in (2 tot 80 tekens, geen < of >).';
    if (!validEmail(email)) errors.email = 'Vul een geldig e-mailadres in.';
    if (!validPhone(phone)) errors.phone = 'Vul een geldig telefoonnummer in.';
    if (Object.keys(errors).length) return fail(res, 400, 'Controleer de ingevulde gegevens.', { fields: errors });
    if (availableSlots(b, await store.appointmentsOnDate(b.slug, body.date), svc, body.date).length) return fail(res, 409, 'Er zijn nog vrije tijden op deze dag. Kies er een om te boeken.');
    if (!(await store.addWaitlist({ slug: b.slug, serviceId: svc.id, serviceName: svc.name, date: body.date, name, email, phone }))) return fail(res, 409, 'Je staat al op de wachtlijst voor deze dag, of de wachtlijst is vol.');
    return json(res, 201, { ok: true });
  }

  if ((r = p.match(/^\/api\/bookings\/([a-f0-9]{24})$/)) && m === 'GET') {
    let a = await store.getAppointment(r[1]);
    if (!a) return fail(res, 404, 'Afspraak niet gevonden.');
    // Klant komt terug van Stripe terwijl de webhook nog onderweg is: vraag de sessie zelf op.
    if (a.status === 'pending' && a.paymentProvider === 'stripe' && a.paymentId && provider.name === 'stripe' && !limited('chk:' + clientIp(req), 60, 10 * 60e3)) {
      try {
        const s = await provider.getSession(a.paymentId, a.paymentAccount);
        if (s.payment_status === 'paid') a = { ...(await settlePaid(a.id, s)), businessName: a.businessName };
      } catch (e) { console.error('Sessie opvragen mislukt:', e.message); }
    }
    return json(res, 200, apptPublic(a));
  }

  // Demo-betaling (alleen voor afspraken met nagebootste betaling)
  if ((r = p.match(/^\/api\/pay\/([a-f0-9]{24})$/)) && m === 'POST') {
    if (limited('pay:' + clientIp(req), 30, 10 * 60e3)) return fail(res, 429, 'Te veel pogingen.');
    const body = await readBody(req);
    const a = await store.getAppointment(r[1]);
    if (!a || a.paymentProvider !== 'mock') return fail(res, 404, 'Afspraak niet gevonden.');
    if (a.status !== 'pending') return fail(res, 409, a.status === 'expired' ? 'De betaaltijd is verlopen; de tijd is weer vrijgegeven. Boek opnieuw.' : 'Deze afspraak wacht niet op betaling.', { status: a.status });
    if (body.result !== 'paid' && body.result !== 'cancelled') return fail(res, 400, 'Ongeldig resultaat.');
    const status = body.result === 'paid' ? 'confirmed' : 'cancelled';
    await store.setAppointmentStatus(a.id, status);
    return json(res, 200, { status, next: `/b/${a.businessSlug}?bevestiging=${a.id}` });
  }

  // ----- dashboard: alles hieronder is afgebakend op de salon van de ingelogde kapper -----
  if (p.startsWith('/api/admin/')) {
    const user = await currentUser(req);
    if (!user) return fail(res, 401, 'Niet ingelogd.');
    let b = await store.getBusinessByUser(user.id);
    if (!b) return fail(res, 404, 'Geen salon bij dit account.');

    if (p.startsWith('/api/admin/stripe/') && m === 'POST') {
      if (!billed(b)) return fail(res, 404, 'Niet beschikbaar.');
      const back = baseUrl(req) + '/dashboard';
      try {
        if (p === '/api/admin/stripe/connect') {
          let account = b.stripeAccount;
          if (!account) {
            account = (await provider.createAccount(b.slug, user.email)).id;
            await store.setBilling(b.slug, { stripeAccount: account, stripeReady: false });
          }
          return json(res, 200, { url: (await provider.accountLink(account, back, back)).url });
        }
        if (p === '/api/admin/stripe/subscribe') {
          b = await refreshBilling(b);
          if (PAYING.has(b.subStatus)) return fail(res, 409, 'Je abonnement loopt al.');
          const s = await provider.createSubscription({ slug: b.slug, email: user.email, customer: b.subCustomer, successUrl: back, cancelUrl: back });
          await store.setBilling(b.slug, { subCheckout: s.id });
          return json(res, 200, { url: s.url });
        }
        if (p === '/api/admin/stripe/portal' && b.subCustomer) {
          return json(res, 200, { url: (await provider.billingPortal(b.subCustomer, back)).url });
        }
      } catch (e) {
        console.error('Stripe-fout voor ' + b.slug + ':', e.message);
        return fail(res, 502, 'Stripe gaf een fout. Probeer het later opnieuw.');
      }
      return fail(res, 404, 'Onbekend API-adres.');
    }

    if (p === '/api/admin/data' && m === 'GET') {
      b = await refreshBilling(b);
      return json(res, 200, { user: { email: user.email }, business: { slug: b.slug, name: b.name }, services: b.services.map(publicService), hours: b.hours, appointments: await store.listAppointments(b.slug), waitlist: await store.listWaitlist(b.slug, nowNL().date), settings: { reviewUrl: b.reviewUrl }, today: nowNL().date, demo: provider.name === 'mock', stripeTest: !!provider.testMode, billing: billingOf(b) });
    }
    if (p === '/api/admin/services' && m === 'POST') {
      const r2 = parseService(await readBody(req));
      if (r2.error) return fail(res, 400, r2.error);
      if ((await store.countServices(b.slug)) >= 30) return fail(res, 400, 'Maximaal 30 diensten.');
      await store.addService(b.slug, r2.value);
      return json(res, 201, { ok: true });
    }
    if ((r = p.match(/^\/api\/admin\/services\/(s[a-f0-9]{1,16})$/))) {
      if (!b.services.some((s) => s.id === r[1])) return fail(res, 404, 'Dienst niet gevonden.');
      if (m === 'PUT') {
        const r2 = parseService(await readBody(req));
        if (r2.error) return fail(res, 400, r2.error);
        await store.updateService(b.slug, r[1], r2.value);
        return json(res, 200, { ok: true });
      }
      if (m === 'DELETE') {
        if (b.services.length <= 1) return fail(res, 400, 'Je hebt minimaal één dienst nodig.');
        await store.deleteService(b.slug, r[1]);
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/admin/hours' && m === 'PUT') {
      const r2 = parseHours((await readBody(req)).hours);
      if (r2.error) return fail(res, 400, r2.error);
      await store.setHours(b.slug, r2.value);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/settings' && m === 'PUT') {
      const reviewUrl = str((await readBody(req)).reviewUrl);
      if (reviewUrl && !validReviewUrl(reviewUrl)) return fail(res, 400, 'Vul een geldige link in die begint met https://');
      await store.setReviewUrl(b.slug, reviewUrl);
      return json(res, 200, { ok: true });
    }
    if ((r = p.match(/^\/api\/admin\/appointments\/([a-f0-9]{24})\/(noshow|undo-noshow)$/)) && m === 'POST') {
      const a = await store.getAppointment(r[1]);
      if (!a || a.businessSlug !== b.slug) return fail(res, 404, 'Afspraak niet gevonden.');
      const now = nowNL();
      if (r[2] === 'noshow' && (a.date > now.date || (a.date === now.date && toMin(a.start) > now.minutes))) return fail(res, 409, 'Deze afspraak is nog niet begonnen.');
      if (!(await store.setNoShow(b.slug, a.id, r[2] === 'noshow'))) return fail(res, 409, r[2] === 'noshow' ? 'Alleen een bevestigde afspraak kan als no-show worden gemarkeerd.' : 'Deze afspraak is geen no-show.');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/waitlist/invite' && m === 'POST') {
      const body = await readBody(req);
      if (!b.services.some((s) => s.id === body.serviceId) || !validDate(body.date)) return fail(res, 400, 'Ongeldige dienst of datum.');
      const w = await store.inviteFirst(b.slug, body.serviceId, body.date);
      if (!w) return fail(res, 404, 'Er staat niemand meer op de wachtlijst voor deze dag.');
      const link = `${baseUrl(req)}/b/${b.slug}?dienst=${encodeURIComponent(w.serviceId)}&datum=${w.date}`;
      try { await mail.send({ to: w.email, ...reminders.inviteText(w, b.name, link) }); }
      catch (e) { await store.uninvite(w.id); console.error('Uitnodiging mailen mislukt:', e.message); return fail(res, 502, 'De uitnodiging kon niet worden verstuurd. Probeer het later opnieuw.'); }
      return json(res, 200, { ok: true, invited: w.name });
    }
    if ((r = p.match(/^\/api\/admin\/appointments\/([a-f0-9]{24})\/cancel$/)) && m === 'POST') {
      if (!(await store.cancelAppointment(b.slug, r[1]))) return fail(res, 404, 'Afspraak niet gevonden.');
      return json(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'Onbekend API-adres.');
}

// ---------- statische bestanden ----------
// Een proxy ervoor (Cloudflare) laat browsers .js en .css uren bewaren. Met een
// versie in het adres hoort bij een nieuwe pagina altijd ook het nieuwe script.
const versions = new Map();
const versionOf = (url) => {
  if (!versions.has(url)) versions.set(url, crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC, url))).digest('hex').slice(0, 10));
  return versions.get(url);
};
const versioned = (html) => html.replace(/(src|href)="(\/(?:js|css)\/[\w-]+\.(?:js|css))"/g, (m, attr, url) => `${attr}="${url}?v=${versionOf(url)}"`);

function serveFile(req, res, file, status = 200, seoHead = null, noindex = false, fill = null) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Niet gevonden', { 'Content-Type': 'text/plain; charset=utf-8' });
    const ext = path.extname(file).toLowerCase();
    const html = () => {
      let out = versioned(data.toString('utf8')).replace('<!--SEO-->', () => seoHead || '');
      if (fill) for (const k of Object.keys(fill)) out = out.split(k).join(fill[k]);
      return out;
    };
    send(res, status, req.method === 'HEAD' ? '' : ext === '.html' ? html() : data, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...(noindex ? { 'X-Robots-Tag': 'noindex, nofollow' } : {})
    });
  });
}

function route(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'Ongeldig verzoek'); }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Ongeldig verzoek'); }

  if (p.startsWith('/api/')) {
    // CSRF-bescherming: schrijvende verzoeken moeten JSON zijn (SameSite=Strict op cookie als tweede laag).
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && req.method !== 'DELETE' && p !== '/api/webhooks/stripe'
      && !String(req.headers['content-type'] || '').startsWith('application/json') && Number(req.headers['content-length'] || 0) > 0) {
      return fail(res, 415, 'Content-Type moet application/json zijn.');
    }
    return api(req, res, url).catch((e) => {
      if (e.status) return fail(res, e.status, e.status === 413 ? 'Verzoek te groot.' : e.message);
      console.error('Fout:', e);
      fail(res, 500, 'Er ging iets mis op de server.');
    });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Methode niet toegestaan');

  const notFound = () => serveFile(req, res, path.join(PUBLIC, '404.html'), 404, seo.PAGES.notFound(), true);
  if (p === '/robots.txt') return send(res, 200, req.method === 'HEAD' ? '' : seo.robotsTxt(), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  if (p === '/sitemap.xml') {
    return store.listSlugs().then((slugs) => send(res, 200, req.method === 'HEAD' ? '' : seo.sitemapXml(slugs), { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }),
      () => send(res, 500, 'Serverfout'));
  }
  if (p === '/') return serveFile(req, res, path.join(PUBLIC, 'index.html'), 200, seo.PAGES.home());
  if (/^\/b\/[a-z0-9-]{1,60}\/?$/.test(p)) {
    return store.getBusiness(p.split('/')[2]).then((b) => (b
      ? serveFile(req, res, path.join(PUBLIC, 'booking.html'), 200, seo.PAGES.salon(b), url.searchParams.has('bevestiging'), seo.salonContent(b))
      : notFound()), () => send(res, 500, 'Serverfout'));
  }
  if (/^\/pay\/[a-f0-9]{24}$/.test(p)) return serveFile(req, res, path.join(PUBLIC, 'pay.html'), 200, seo.PAGES.pay(), true);
  if (p === '/dashboard' || p === '/dashboard/') return serveFile(req, res, path.join(PUBLIC, 'dashboard.html'), 200, seo.PAGES.dashboard(), true);

  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep) || path.extname(file) === '.html') return notFound();
  fs.stat(file, (err, st) => (err || !st.isFile() ? notFound() : serveFile(req, res, file)));
}

const server = http.createServer(route);
store.init().then(() => {
  reminders.start(Number(process.env.REMINDER_INTERVAL_MS) || 60e3);
  server.listen(PORT, HOST, () => {
    console.log(`AfspraakKlaar draait op http://${HOST}:${PORT}  (betaalprovider: ${provider.name}${provider.testMode ? ', testmodus' : ''})`);
    if (provider.name === 'mock') console.log('LET OP: geen STRIPE_SECRET_KEY gezet; nagebootste demo-betaling is actief (geen echt geld).');
    if (provider.name === 'stripe') {
      if (!provider.hasWebhookSecret) console.log('LET OP: STRIPE_WEBHOOK_SECRET ontbreekt; betalingen worden alleen bevestigd als de klant terugkeert op de site.');
      if (!BASE_URL) console.log('LET OP: BASE_URL niet gezet; Stripe-terugkeer-URL wordt afgeleid van het Host-verzoek.');
    }
  });
}).catch((e) => { console.error('Starten mislukt:', e.message); process.exit(1); });
const shutdown = () => server.close(() => Promise.resolve(store.close()).finally(() => process.exit(0)));
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
