'use strict';
// Betaalproviders. Sleutels komen UITSLUITEND uit omgevingsvariabelen; er staat niets in de code of repo.
//   STRIPE_SECRET_KEY      sk_test_... of sk_live_...  (zonder sleutel: demo-betaling)
//   STRIPE_WEBHOOK_SECRET  whsec_...                   (voor /api/webhooks/stripe)
//   STRIPE_CONNECT_ACCOUNT acct_...                    (bestemming van de uitbetaling; standaard hieronder)
// Geen Stripe-SDK: we praten direct met de REST-API van Stripe en controleren webhooks zelf.
const crypto = require('crypto');

const MIN_DEPOSIT_CENTS = 50;
const DEFAULT_CONNECT_ACCOUNT = 'acct_1UejoEBmInuwftb3'; // een account-id is geen geheim
// Skinvaults-stijl: primair #28292e, secundair #166afe
const BRAND = { primary: '#28292e', secondary: '#166afe' };
const STATEMENT_DESCRIPTOR = 'AFSPRAAKKLAAR'; // Stripe-minimum voor EUR

const mock = {
  name: 'mock',
  pendingMinutes: 10,
  async createPayment({ bookingId }) {
    return { providerId: 'mock_' + bookingId, checkoutUrl: '/pay/' + bookingId };
  }
};

function form(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'object' ? form(x, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(x)])));
    else if (typeof v === 'object') form(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

function createStripe({ secretKey, webhookSecret, apiBase, connectAccount }) {
  const destination = connectAccount || DEFAULT_CONNECT_ACCOUNT;
  const base = (apiBase || 'https://api.stripe.com').replace(/\/$/, '');
  async function call(method, path, body, idempotencyKey) {
    const headers = { Authorization: 'Bearer ' + secretKey };
    let payload;
    if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form(body)).toString(); }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const r = await fetch(base + path, { method, headers, body: payload, signal: AbortSignal.timeout(15000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Stripe-fout ' + r.status + ': ' + ((data.error && data.error.message) || 'onbekend'));
    return data;
  }
  return {
    name: 'stripe',
    pendingMinutes: 35, // Stripe Checkout blijft minimaal 30 minuten geldig
    testMode: secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_'),
    hasWebhookSecret: !!webhookSecret,
    connectAccount: destination,
    // iDEAL (en kaart) via Stripe Checkout. De afspraak-id staat in client_reference_id en metadata.
    async createPayment({ bookingId, amountCents, description, successUrl, cancelUrl, customerEmail }) {
      const s = await call('POST', '/v1/checkout/sessions', {
        mode: 'payment',
        payment_method_types: ['ideal', 'card'],
        client_reference_id: bookingId,
        customer_email: customerEmail,
        locale: 'nl',
        success_url: successUrl,
        cancel_url: cancelUrl,
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
        metadata: { booking_id: bookingId },
        payment_intent_data: { description, statement_descriptor: STATEMENT_DESCRIPTOR, metadata: { booking_id: bookingId }, transfer_data: { destination } },
        branding_settings: { display_name: 'AfspraakKlaar', background_color: BRAND.primary, button_color: BRAND.secondary },
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: amountCents, product_data: { name: description } } }]
      }, 'afspraak-' + bookingId);
      return { providerId: s.id, checkoutUrl: s.url };
    },
    getSession: (id) => call('GET', '/v1/checkout/sessions/' + encodeURIComponent(id)),
    refund: (paymentIntent, bookingId) => call('POST', '/v1/refunds', { payment_intent: paymentIntent, metadata: { booking_id: bookingId } }, 'refund-' + bookingId),
    // Controleert de Stripe-Signature-header (HMAC-SHA256 over "t.payload") en geeft het event terug.
    verifyWebhook(rawBody, header, toleranceSec = 300) {
      if (!webhookSecret) throw Object.assign(new Error('STRIPE_WEBHOOK_SECRET ontbreekt.'), { status: 503 });
      const parts = String(header || '').split(',').map((p) => p.trim().split('='));
      const t = (parts.find((p) => p[0] === 't') || [])[1];
      const sigs = parts.filter((p) => p[0] === 'v1').map((p) => p[1]);
      const bad = () => Object.assign(new Error('Ongeldige handtekening.'), { status: 400 });
      if (!t || !sigs.length || !/^\d+$/.test(t)) throw bad();
      const expected = crypto.createHmac('sha256', webhookSecret).update(t + '.').update(rawBody).digest();
      const ok = sigs.some((s) => { const b = Buffer.from(s, 'hex'); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
      if (!ok || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) throw bad();
      try { return JSON.parse(rawBody.toString('utf8')); } catch { throw bad(); }
    }
  };
}

function getProvider(env = process.env) {
  const want = (env.PAYMENT_PROVIDER || '').toLowerCase();
  const key = (env.STRIPE_SECRET_KEY || '').trim();
  if (want === 'mock' || (!want && !key)) return mock;
  if (want && want !== 'stripe') throw new Error('Onbekende PAYMENT_PROVIDER "' + want + '". Kies "stripe" of "mock".');
  if (!/^(sk|rk)_(test|live)_/.test(key)) throw new Error('STRIPE_SECRET_KEY ontbreekt of is ongeldig (verwacht sk_test_… of sk_live_…).');
  return createStripe({ secretKey: key, webhookSecret: (env.STRIPE_WEBHOOK_SECRET || '').trim(), apiBase: env.STRIPE_API_BASE, connectAccount: (env.STRIPE_CONNECT_ACCOUNT || '').trim() });
}

module.exports = { getProvider, createStripe, mock, MIN_DEPOSIT_CENTS };
