'use strict';
// Opslag bovenop src/db.js. Alles is per salon (business_slug) afgebakend.
const crypto = require('crypto');
const dbmod = require('./db');

let db = null;
const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');

async function init() {
  db = await dbmod.open();
  const applied = await dbmod.migrate(db);
  if (applied.length) console.log('Migraties toegepast: ' + applied.join(', '));
  await seedDemo();
  return db;
}
const close = () => db && db.close();
const q = (sql, params) => db.query(sql, params);

// ---------- demo-salon (zonder eigenaar; altijd met nagebootste betaling) ----------
async function seedDemo() {
  if (process.env.SEED_DEMO === '0') return;
  const n = (await q('SELECT COUNT(*) AS n FROM businesses')).rows[0].n;
  if (Number(n) > 0) return;
  const wd = { open: '09:00', close: '18:00' };
  await createBusiness(db, {
    slug: 'demo-barbershop', userId: null, name: 'Demo Barbershop', city: 'Utrecht',
    description: 'Knippen, baard trimmen en scheren in het hart van de stad. Dit is een demobedrijf.',
    hours: { 0: null, 1: null, 2: { ...wd }, 3: { ...wd }, 4: { open: '09:00', close: '21:00' }, 5: { ...wd }, 6: { open: '09:00', close: '16:00' } },
    services: [
      { id: 's1', name: 'Knippen heren', duration: 30, price: 2500, depositPercent: 30 },
      { id: 's2', name: 'Knippen + baard', duration: 45, price: 3500, depositPercent: 30 },
      { id: 's3', name: 'Baard trimmen', duration: 20, price: 1500, depositPercent: 25 },
      { id: 's4', name: 'Kinderen t/m 12 jaar', duration: 30, price: 1800, depositPercent: 20 }
    ]
  });
}

const DEFAULT_HOURS = () => {
  const wd = { open: '09:00', close: '18:00' };
  return { 0: null, 1: null, 2: { ...wd }, 3: { ...wd }, 4: { ...wd }, 5: { ...wd }, 6: { open: '09:00', close: '16:00' } };
};
const DEFAULT_SERVICES = () => [
  { name: 'Knippen', duration: 30, price: 2500, depositPercent: 30 },
  { name: 'Knippen + baard', duration: 45, price: 3500, depositPercent: 30 }
];

async function createBusiness(t, b) {
  await t.query('INSERT INTO businesses (slug, user_id, name, city, description, hours, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [b.slug, b.userId, b.name, b.city, b.description, JSON.stringify(b.hours), Date.now()]);
  let i = 0;
  for (const s of b.services) {
    await t.query('INSERT INTO services (id, business_slug, name, duration, price, deposit_percent, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [s.id || 's' + newId(4), b.slug, s.name, s.duration, s.price, s.depositPercent, i++]);
  }
}

// ---------- accounts ----------
const slugify = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'salon';

async function findUserByEmail(email) {
  return (await q('SELECT id, email, password_hash FROM users WHERE email = $1', [email])).rows[0] || null;
}

// Maakt account + salon (met voorbeelddiensten) in één transactie. Gooit {code:'EMAIL_TAKEN'} bij dubbel e-mailadres.
async function registerUser({ email, passwordHash, salonName, city }) {
  const id = newId(12);
  return db.tx(async (t) => {
    const dup = await t.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (dup.rows.length) throw Object.assign(new Error('Dit e-mailadres is al in gebruik.'), { code: 'EMAIL_TAKEN' });
    await t.query('INSERT INTO users (id, email, password_hash, created_at) VALUES ($1,$2,$3,$4)', [id, email, passwordHash, Date.now()]);
    const base = slugify(salonName);
    let slug = base;
    for (let n = 2; (await t.query('SELECT 1 FROM businesses WHERE slug = $1', [slug])).rows.length; n++) slug = base + '-' + n;
    await createBusiness(t, { slug, userId: id, name: salonName, city, description: 'Online een afspraak maken bij ' + salonName + '.', hours: DEFAULT_HOURS(), services: DEFAULT_SERVICES() });
    return { id, slug };
  });
}

async function createSession(userId, tokenHash, ttlMs) {
  const now = Date.now();
  await q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ($1,$2,$3,$4)', [tokenHash, userId, now, now + ttlMs]);
  await q('DELETE FROM sessions WHERE expires_at <= $1', [now]);
}
async function sessionUser(tokenHash) {
  const r = (await q('SELECT u.id, u.email, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1', [tokenHash])).rows[0];
  if (!r) return null;
  if (r.expires_at <= Date.now()) { await deleteSession(tokenHash); return null; }
  return { id: r.id, email: r.email };
}
const deleteSession = (tokenHash) => q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);

// ---------- bedrijven en diensten ----------
const serviceFromRow = (s) => ({ id: s.id, name: s.name, duration: s.duration, price: s.price, depositPercent: s.deposit_percent });

async function getBusiness(slug) {
  const r = (await q('SELECT * FROM businesses WHERE slug = $1', [slug])).rows[0];
  if (!r) return null;
  const services = (await q('SELECT * FROM services WHERE business_slug = $1 ORDER BY sort_order, id', [slug])).rows.map(serviceFromRow);
  return {
    slug: r.slug, userId: r.user_id, name: r.name, city: r.city, description: r.description, hours: JSON.parse(r.hours), services,
    stripeAccount: r.stripe_account, stripeReady: !!Number(r.stripe_ready),
    subCheckout: r.sub_checkout, subId: r.sub_id, subCustomer: r.sub_customer, subStatus: r.sub_status, reviewUrl: r.review_url || ''
  };
}
const listSlugs = async () => (await q('SELECT slug FROM businesses ORDER BY slug')).rows.map((r) => r.slug);
const getBusinessByUser = async (userId) => {
  const r = (await q('SELECT slug FROM businesses WHERE user_id = $1', [userId])).rows[0];
  return r ? getBusiness(r.slug) : null;
};
const countServices = async (slug) => Number((await q('SELECT COUNT(*) AS n FROM services WHERE business_slug = $1', [slug])).rows[0].n);
const addService = async (slug, s) => {
  const order = Number((await q('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM services WHERE business_slug = $1', [slug])).rows[0].n);
  await q('INSERT INTO services (id, business_slug, name, duration, price, deposit_percent, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    ['s' + newId(4), slug, s.name, s.duration, s.price, s.depositPercent, order]);
};
const updateService = async (slug, id, s) => (await q('UPDATE services SET name=$1, duration=$2, price=$3, deposit_percent=$4 WHERE id=$5 AND business_slug=$6', [s.name, s.duration, s.price, s.depositPercent, id, slug])).count > 0;
const deleteService = async (slug, id) => (await q('DELETE FROM services WHERE id=$1 AND business_slug=$2', [id, slug])).count > 0;
const setHours = (slug, hours) => q('UPDATE businesses SET hours = $1 WHERE slug = $2', [JSON.stringify(hours), slug]);

const setReviewUrl = (slug, url) => q('UPDATE businesses SET review_url = $1 WHERE slug = $2', [url || null, slug]);

// ---------- betalingen van de salon ----------
const PAYMENT_COLUMNS = { stripeAccount: 'stripe_account', stripeReady: 'stripe_ready', subCheckout: 'sub_checkout', subId: 'sub_id', subCustomer: 'sub_customer', subStatus: 'sub_status' };
async function setBilling(slug, fields) {
  const names = Object.keys(fields).filter((k) => PAYMENT_COLUMNS[k]);
  if (!names.length) return;
  const values = names.map((k) => (k === 'stripeReady' ? (fields[k] ? 1 : 0) : fields[k]));
  await q(`UPDATE businesses SET ${names.map((k, i) => `${PAYMENT_COLUMNS[k]} = $${i + 1}`).join(', ')} WHERE slug = $${names.length + 1}`, [...values, slug]);
}
const slugByColumn = async (column, value) => ((await q(`SELECT slug FROM businesses WHERE ${column} = $1`, [value])).rows[0] || {}).slug || null;
const slugByStripeAccount = (account) => slugByColumn('stripe_account', account);
const slugBySubscription = (id) => slugByColumn('sub_id', id);

// ---------- afspraken ----------
const apptFromRow = (r) => ({
  id: r.id, businessSlug: r.business_slug, serviceId: r.service_id, serviceName: r.service_name, duration: r.duration, price: r.price, deposit: r.deposit,
  date: r.appt_date, start: r.start_time, end: r.end_time, name: r.name, email: r.email, phone: r.phone, status: r.status,
  createdAt: r.created_at, expiresAt: r.expires_at, paymentProvider: r.payment_provider, paymentId: r.payment_id, checkoutUrl: r.checkout_url, paymentNote: r.payment_note, paymentAccount: r.payment_account
});

// Laat onbetaalde reserveringen verlopen zodat de tijd weer vrijkomt.
const expirePending = () => q("UPDATE appointments SET status = 'expired' WHERE status = 'pending' AND expires_at <= $1", [Date.now()]);

async function appointmentsOnDate(slug, date) {
  await expirePending();
  return (await q('SELECT * FROM appointments WHERE business_slug = $1 AND appt_date = $2', [slug, date])).rows.map(apptFromRow);
}
async function insertAppointment(a) {
  await q(`INSERT INTO appointments (id, business_slug, service_id, service_name, duration, price, deposit, appt_date, start_time, end_time, name, email, phone, status, created_at, expires_at, payment_provider)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [a.id, a.businessSlug, a.serviceId, a.serviceName, a.duration, a.price, a.deposit, a.date, a.start, a.end, a.name, a.email, a.phone, a.status, a.createdAt, a.expiresAt, a.paymentProvider || null]);
}
async function getAppointment(id) {
  await expirePending();
  const r = (await q('SELECT a.*, b.name AS business_name, b.user_id AS business_user FROM appointments a JOIN businesses b ON b.slug = a.business_slug WHERE a.id = $1', [id])).rows[0];
  return r ? { ...apptFromRow(r), businessName: r.business_name } : null;
}
const setAppointmentStatus = (id, status, extra = {}) =>
  q('UPDATE appointments SET status = $1, payment_note = COALESCE($2, payment_note) WHERE id = $3', [status, extra.note || null, id]);
const setAppointmentPayment = (id, paymentId, checkoutUrl, account) =>
  q('UPDATE appointments SET payment_id = $1, checkout_url = $2, payment_account = $3 WHERE id = $4', [paymentId, checkoutUrl, account || null, id]);
const listAppointments = async (slug) => {
  await expirePending();
  return (await q("SELECT * FROM appointments WHERE business_slug = $1 AND status <> 'expired' ORDER BY appt_date, start_time", [slug])).rows.map(apptFromRow);
};
// Alleen annuleren binnen de eigen salon; geeft true als er iets geannuleerd is of de afspraak bestaat.
async function cancelAppointment(slug, id) {
  const r = (await q('SELECT status FROM appointments WHERE id = $1 AND business_slug = $2', [id, slug])).rows[0];
  if (!r) return false;
  if (r.status === 'pending' || r.status === 'confirmed') await q("UPDATE appointments SET status = 'cancelled' WHERE id = $1 AND business_slug = $2", [id, slug]);
  return true;
}

// Alleen tellingen, geen persoonsgegevens. De demo-salon (zonder eigenaar) telt niet mee.
async function stats() {
  await expirePending();
  const one = async (sql) => Number((await q(sql)).rows[0].n);
  return {
    kappers: await one('SELECT COUNT(*) AS n FROM businesses WHERE user_id IS NOT NULL'),
    boekingen: await one("SELECT COUNT(*) AS n FROM appointments a JOIN businesses b ON b.slug = a.business_slug WHERE b.user_id IS NOT NULL AND a.status <> 'expired'"),
    betalingen: await one("SELECT COUNT(*) AS n FROM appointments a JOIN businesses b ON b.slug = a.business_slug WHERE b.user_id IS NOT NULL AND a.status = 'confirmed' AND a.payment_provider = 'stripe'")
  };
}


// ---------- no-shows ----------
// Alleen een bevestigde afspraak kan no-show worden, en een no-show kan terug naar bevestigd.
async function setNoShow(slug, id, flag) {
  const from = flag ? 'confirmed' : 'no_show', to = flag ? 'no_show' : 'confirmed';
  return (await q('UPDATE appointments SET status = $1 WHERE id = $2 AND business_slug = $3 AND status = $4', [to, id, slug, from])).count > 0;
}
async function hasNoShow(slug, email, phone) {
  return (await q("SELECT 1 FROM appointments WHERE business_slug = $1 AND status = 'no_show' AND (email = $2 OR phone = $3) LIMIT 1", [slug, email, phone])).rows.length > 0;
}

// ---------- herinneringen ----------
// Bevestigde afspraken van echte salons in een klein datumvenster, met wat nodig is voor de mail.
async function reminderCandidates(fromDate, toDate) {
  return (await q(`SELECT a.*, b.name AS business_name, b.review_url AS review_url FROM appointments a JOIN businesses b ON b.slug = a.business_slug
    WHERE a.status = 'confirmed' AND b.user_id IS NOT NULL AND a.appt_date >= $1 AND a.appt_date <= $2`, [fromDate, toDate])).rows
    .map((r) => ({ ...apptFromRow(r), businessName: r.business_name, reviewUrl: r.review_url || '', r24: !!Number(r.reminder_24_sent), r1: !!Number(r.reminder_1_sent), followup: !!Number(r.followup_sent) }));
}
const FLAGS = { r24: 'reminder_24_sent', r1: 'reminder_1_sent', followup: 'followup_sent' };
// Zet de vlag alleen als hij nog uit stond: precies een proces/ronde mag de mail versturen.
const claimReminder = async (id, kind) => (await q(`UPDATE appointments SET ${FLAGS[kind]} = 1 WHERE id = $1 AND ${FLAGS[kind]} = 0`, [id])).count > 0;
const releaseReminder = (id, kind) => q(`UPDATE appointments SET ${FLAGS[kind]} = 0 WHERE id = $1`, [id]);

// ---------- wachtlijst ----------
const waitFromRow = (r) => ({ id: r.id, serviceId: r.service_id, serviceName: r.service_name, date: r.appt_date, name: r.name, email: r.email, phone: r.phone, status: r.status, createdAt: r.created_at, invitedAt: r.invited_at });
async function addWaitlist(w) {
  const dup = await q("SELECT 1 FROM waitlist WHERE business_slug = $1 AND service_id = $2 AND appt_date = $3 AND email = $4 AND status = 'waiting'", [w.slug, w.serviceId, w.date, w.email]);
  if (dup.rows.length) return false;
  const n = Number((await q("SELECT COUNT(*) AS n FROM waitlist WHERE business_slug = $1 AND appt_date = $2 AND status = 'waiting'", [w.slug, w.date])).rows[0].n);
  if (n >= 50) return false;
  await q('INSERT INTO waitlist (id, business_slug, service_id, service_name, appt_date, name, email, phone, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [newId(), w.slug, w.serviceId, w.serviceName, w.date, w.name, w.email, w.phone, 'waiting', Date.now()]);
  return true;
}
const listWaitlist = async (slug, fromDate) =>
  (await q("SELECT * FROM waitlist WHERE business_slug = $1 AND appt_date >= $2 ORDER BY appt_date, created_at", [slug, fromDate])).rows.map(waitFromRow);
// Pakt de oudste wachtende voor deze dienst en dag en zet hem op 'invited'; null als er niemand is.
async function inviteFirst(slug, serviceId, date) {
  return db.tx(async (t) => {
    const r = (await t.query("SELECT * FROM waitlist WHERE business_slug = $1 AND service_id = $2 AND appt_date = $3 AND status = 'waiting' ORDER BY created_at LIMIT 1", [slug, serviceId, date])).rows[0];
    if (!r) return null;
    await t.query("UPDATE waitlist SET status = 'invited', invited_at = $1 WHERE id = $2", [Date.now(), r.id]);
    return waitFromRow(r);
  });
}
const uninvite = (id) => q("UPDATE waitlist SET status = 'waiting', invited_at = NULL WHERE id = $1", [id]);

// Eenvoudige slot per sleutel zodat controle + reservering van een tijd niet door elkaar lopen.
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

module.exports = { listSlugs,
  init, close, newId, withLock, slugify,
  findUserByEmail, registerUser, createSession, sessionUser, deleteSession,
  setReviewUrl, setNoShow, hasNoShow, reminderCandidates, claimReminder, releaseReminder, addWaitlist, listWaitlist, inviteFirst, uninvite,
  getBusiness, getBusinessByUser, countServices, addService, updateService, deleteService, setHours,
  setBilling, slugByStripeAccount, slugBySubscription,
  appointmentsOnDate, insertAppointment, getAppointment, setAppointmentStatus, setAppointmentPayment, listAppointments, cancelAppointment, stats
};
