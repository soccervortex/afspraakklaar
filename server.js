'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./src/store');
const { availableSlots, validDate, toMin, fromMin, nowNL } = require('./src/slots');
const { getProvider } = require('./src/payments');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'demo';
const ADMIN_SLUG = 'demo-barbershop';
const BOOK_LIMIT = Number(process.env.BOOKING_RATE_LIMIT) || 10; // pogingen per IP per 10 min
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const PUBLIC = path.join(__dirname, 'public');
const SESSION_MS = 8 * 3600 * 1000;
const provider = getProvider();

store.load();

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
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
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

// ---------- sessies ----------
const sessions = new Map();
function parseCookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}
function isAdmin(req) {
  const sid = parseCookies(req).sid;
  const s = sid && sessions.get(sid);
  if (!s) return false;
  if (s > Date.now()) return true;
  sessions.delete(sid); return false;
}
function cookie(req, value, maxAge) {
  const secure = (req.headers['x-forwarded-proto'] === 'https' && TRUST_PROXY) ? '; Secure' : '';
  return `sid=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}
function passwordOk(input) {
  const a = crypto.createHash('sha256').update(String(input)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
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

function parseService(b, existingIds) {
  const name = str(b.name);
  const duration = Number(b.duration), price = Number(b.price), pct = Number(b.depositPercent);
  if (!validName(name, 2, 60)) return { error: 'Naam moet 2 tot 60 tekens zijn.' };
  if (!Number.isInteger(duration) || duration < 5 || duration > 480 || duration % 5) return { error: 'Duur moet een veelvoud van 5 minuten zijn (5 t/m 480).' };
  if (!Number.isInteger(price) || price < 0 || price > 100000) return { error: 'Prijs in centen moet tussen 0 en 100000 liggen.' };
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) return { error: 'Aanbetaling moet een heel percentage van 0 t/m 100 zijn.' };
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

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  let r;

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})$/)) && m === 'GET') {
    const b = store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    return json(res, 200, { slug: b.slug, name: b.name, city: b.city, description: b.description, services: b.services.map(publicService), hours: b.hours, today: nowNL().date });
  }

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})\/slots$/)) && m === 'GET') {
    const b = store.getBusiness(r[1]);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');
    const svc = b.services.find((s) => s.id === url.searchParams.get('service'));
    const date = url.searchParams.get('date');
    if (!svc) return fail(res, 400, 'Kies een geldige dienst.');
    if (!validDate(date)) return fail(res, 400, 'Kies een geldige datum.');
    return json(res, 200, { date, slots: availableSlots(b, svc, date) });
  }

  if ((r = p.match(/^\/api\/b\/([a-z0-9-]{1,60})\/bookings$/)) && m === 'POST') {
    if (limited('book:' + clientIp(req), BOOK_LIMIT, 10 * 60e3)) return fail(res, 429, 'Te veel pogingen. Probeer het over een paar minuten opnieuw.');
    const body = await readBody(req);
    const b = store.getBusiness(r[1]);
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

    // Synchroon blok: controle en reservering zonder await ertussen => geen dubbele boeking.
    if (!availableSlots(b, svc, body.date).includes(body.time)) {
      return fail(res, 409, 'Deze tijd is helaas niet meer beschikbaar. Kies een andere tijd.');
    }
    const deposit = depositOf(svc);
    const id = store.newId();
    const appt = {
      id, serviceId: svc.id, serviceName: svc.name, duration: svc.duration, price: svc.price, deposit,
      date: body.date, start: body.time, end: fromMin(toMin(body.time) + svc.duration),
      name, email, phone, status: deposit > 0 ? 'pending' : 'confirmed',
      createdAt: Date.now(), expiresAt: Date.now() + store.PENDING_MINUTES * 60e3
    };
    b.appointments.push(appt);
    store.save();

    if (deposit === 0) return json(res, 201, { id, status: 'confirmed', next: `/b/${b.slug}?bevestiging=${id}` });
    try {
      const pay = await provider.createPayment({ bookingId: id, amountCents: deposit, description: `Aanbetaling ${svc.name} bij ${b.name}`, redirectUrl: `/b/${b.slug}?bevestiging=${id}` });
      appt.paymentId = pay.providerId; store.save();
      return json(res, 201, { id, status: 'pending', next: pay.checkoutUrl });
    } catch (e) {
      appt.status = 'cancelled'; store.save();
      console.error('Betaling aanmaken mislukt:', e.message);
      return fail(res, 502, 'Betaling starten is mislukt. Probeer het later opnieuw.');
    }
  }

  if ((r = p.match(/^\/api\/bookings\/([a-f0-9]{24})$/)) && m === 'GET') {
    const f = store.findAppointment(r[1]);
    if (!f) return fail(res, 404, 'Afspraak niet gevonden.');
    const a = f.appointment;
    return json(res, 200, { id: a.id, status: a.status, business: f.business.name, slug: f.business.slug, service: a.serviceName, date: a.date, start: a.start, end: a.end, price: a.price, deposit: a.deposit, name: a.name, expiresAt: a.expiresAt });
  }

  // Demo-betaling (alleen met mock-provider)
  if ((r = p.match(/^\/api\/pay\/([a-f0-9]{24})$/)) && m === 'POST') {
    if (provider.name !== 'mock') return fail(res, 404, 'Niet beschikbaar.');
    if (limited('pay:' + clientIp(req), 30, 10 * 60e3)) return fail(res, 429, 'Te veel pogingen.');
    const body = await readBody(req);
    const f = store.findAppointment(r[1]);
    if (!f) return fail(res, 404, 'Afspraak niet gevonden.');
    const a = f.appointment;
    if (a.status !== 'pending') return fail(res, 409, a.status === 'expired' ? 'De betaaltijd is verlopen; de tijd is weer vrijgegeven. Boek opnieuw.' : 'Deze afspraak wacht niet op betaling.', { status: a.status });
    if (body.result === 'paid') a.status = 'confirmed';
    else if (body.result === 'cancelled') a.status = 'cancelled';
    else return fail(res, 400, 'Ongeldig resultaat.');
    store.save();
    return json(res, 200, { status: a.status, next: `/b/${f.business.slug}?bevestiging=${a.id}` });
  }

  // ----- dashboard -----
  if (p === '/api/admin/login' && m === 'POST') {
    if (limited('login:' + clientIp(req), 8, 15 * 60e3)) return fail(res, 429, 'Te veel inlogpogingen. Wacht even.');
    const body = await readBody(req);
    if (typeof body.password !== 'string' || !passwordOk(body.password)) return fail(res, 401, 'Onjuist wachtwoord.');
    const sid = crypto.randomBytes(32).toString('hex');
    sessions.set(sid, Date.now() + SESSION_MS);
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, sid, SESSION_MS / 1000) });
  }
  if (p === '/api/admin/logout' && m === 'POST') {
    const sid = parseCookies(req).sid; if (sid) sessions.delete(sid);
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) });
  }
  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return fail(res, 401, 'Niet ingelogd.');
    const b = store.getBusiness(ADMIN_SLUG);
    if (!b) return fail(res, 404, 'Bedrijf niet gevonden.');

    if (p === '/api/admin/data' && m === 'GET') {
      const appts = [...b.appointments].filter((a) => a.status !== 'expired')
        .sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start));
      return json(res, 200, { business: { slug: b.slug, name: b.name }, services: b.services.map(publicService), hours: b.hours, appointments: appts, today: nowNL().date });
    }
    if (p === '/api/admin/services' && m === 'POST') {
      const r2 = parseService(await readBody(req));
      if (r2.error) return fail(res, 400, r2.error);
      if (b.services.length >= 30) return fail(res, 400, 'Maximaal 30 diensten.');
      b.services.push({ id: 's' + store.newId(4), ...r2.value }); store.save();
      return json(res, 201, { ok: true });
    }
    if ((r = p.match(/^\/api\/admin\/services\/(s[a-f0-9]{1,16})$/))) {
      const idx = b.services.findIndex((s) => s.id === r[1]);
      if (idx < 0) return fail(res, 404, 'Dienst niet gevonden.');
      if (m === 'PUT') {
        const r2 = parseService(await readBody(req));
        if (r2.error) return fail(res, 400, r2.error);
        Object.assign(b.services[idx], r2.value); store.save();
        return json(res, 200, { ok: true });
      }
      if (m === 'DELETE') {
        if (b.services.length <= 1) return fail(res, 400, 'Je hebt minimaal één dienst nodig.');
        b.services.splice(idx, 1); store.save();
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/admin/hours' && m === 'PUT') {
      const r2 = parseHours((await readBody(req)).hours);
      if (r2.error) return fail(res, 400, r2.error);
      b.hours = r2.value; store.save();
      return json(res, 200, { ok: true });
    }
    if ((r = p.match(/^\/api\/admin\/appointments\/([a-f0-9]{24})\/cancel$/)) && m === 'POST') {
      const a = b.appointments.find((x) => x.id === r[1]);
      if (!a) return fail(res, 404, 'Afspraak niet gevonden.');
      if (a.status === 'pending' || a.status === 'confirmed') { a.status = 'cancelled'; store.save(); }
      return json(res, 200, { ok: true });
    }
  }
  return fail(res, 404, 'Onbekend API-adres.');
}

// ---------- statische bestanden ----------
function serveFile(req, res, file, status = 200) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Niet gevonden', { 'Content-Type': 'text/plain; charset=utf-8' });
    const ext = path.extname(file).toLowerCase();
    send(res, status, req.method === 'HEAD' ? '' : data, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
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
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && req.method !== 'DELETE'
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

  if (p === '/') return serveFile(req, res, path.join(PUBLIC, 'index.html'));
  if (/^\/b\/[a-z0-9-]{1,60}\/?$/.test(p)) {
    return store.getBusiness(p.split('/')[2])
      ? serveFile(req, res, path.join(PUBLIC, 'booking.html'))
      : serveFile(req, res, path.join(PUBLIC, '404.html'), 404);
  }
  if (/^\/pay\/[a-f0-9]{24}$/.test(p)) return serveFile(req, res, path.join(PUBLIC, 'pay.html'));
  if (p === '/dashboard' || p === '/dashboard/') return serveFile(req, res, path.join(PUBLIC, 'dashboard.html'));

  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep) || path.extname(file) === '.html') return serveFile(req, res, path.join(PUBLIC, '404.html'), 404);
  fs.stat(file, (err, st) => (err || !st.isFile() ? serveFile(req, res, path.join(PUBLIC, '404.html'), 404) : serveFile(req, res, file)));
}

const server = http.createServer(route);
server.listen(PORT, HOST, () => {
  console.log(`AfspraakKlaar draait op http://${HOST}:${PORT}  (betaalprovider: ${provider.name})`);
  if (!process.env.ADMIN_PASSWORD) console.log('LET OP: ADMIN_PASSWORD niet gezet, het demo-wachtwoord "demo" is actief. Gebruik dit nooit in productie.');
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
