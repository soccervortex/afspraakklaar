'use strict';
// Betaalproviders. Sleutels komen UITSLUITEND uit omgevingsvariabelen; er staat niets in de code of repo.
//   STRIPE_SECRET_KEY              sk_test_... of sk_live_...  (zonder sleutel: demo-betaling)
//   STRIPE_WEBHOOK_SECRET          whsec_...  webhook voor "je eigen account" (abonnementen)
//   STRIPE_CONNECT_WEBHOOK_SECRET  whsec_...  webhook voor "gekoppelde accounts" (aanbetalingen)
//   PLATFORM_PRICE_CENTS           maandprijs voor een salon, incl. btw (standaard 3509 = 29 + 21%)
//
// Twee geldstromen, strikt gescheiden:
//   1. Aanbetaling van een klant: rechtstreeks op het Stripe-account van de salon (direct charge).
//   2. Abonnement van de salon: op het account van het platform.
// Geen Stripe-SDK: we praten direct met de REST-API van Stripe en controleren webhooks zelf.
const crypto = require('crypto');

const MIN_DEPOSIT_CENTS = 50;
// Skinvaults-stijl: primair #28292e, secundair #166afe
const BRAND = { primary: '#28292e', secondary: '#166afe' };
const DEFAULT_PRICE_CENTS = 3509; // 29,00 excl. btw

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

function createStripe({ secretKey, webhookSecret, connectWebhookSecret, apiBase, priceCents }) {
  const price = priceCents || DEFAULT_PRICE_CENTS;
  const base = (apiBase || 'https://api.stripe.com').replace(/\/$/, '');
  // `account`: namens welk gekoppeld account; zonder is het het platform zelf.
  async function call(method, path, body, idempotencyKey, account) {
    const headers = { Authorization: 'Bearer ' + secretKey };
    if (account) headers['Stripe-Account'] = account;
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
    hasWebhookSecret: !!(webhookSecret || connectWebhookSecret),
    priceCents: price,

    // ---- het Stripe-account van de salon ----
    createAccount: (slug, email) => call('POST', '/v1/accounts', { type: 'standard', country: 'NL', email, metadata: { salon: slug } }, 'account-' + slug),
    accountLink: (account, returnUrl, refreshUrl) => call('POST', '/v1/account_links', { account, type: 'account_onboarding', return_url: returnUrl, refresh_url: refreshUrl }),
    getAccount: (account) => call('GET', '/v1/accounts/' + encodeURIComponent(account)),

    // ---- aanbetaling: op het account van de salon, het platform raakt het geld niet aan ----
    async createPayment({ bookingId, amountCents, description, successUrl, cancelUrl, customerEmail, account, salonName }) {
      if (!account) throw new Error('Deze salon heeft nog geen Stripe-account.');
      const s = await call('POST', '/v1/checkout/sessions', {
        mode: 'payment',
        client_reference_id: bookingId,
        customer_email: customerEmail,
        locale: 'nl',
        success_url: successUrl,
        cancel_url: cancelUrl,
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
        metadata: { booking_id: bookingId },
        payment_intent_data: { description, metadata: { booking_id: bookingId } },
        branding_settings: { display_name: salonName, background_color: BRAND.primary, button_color: BRAND.secondary },
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: amountCents, product_data: { name: description } } }]
      }, 'afspraak-' + bookingId, account);
      return { providerId: s.id, checkoutUrl: s.url };
    },
    getSession: (id, account) => call('GET', '/v1/checkout/sessions/' + encodeURIComponent(id), undefined, undefined, account),
    refund: (paymentIntent, bookingId, account) => call('POST', '/v1/refunds', { payment_intent: paymentIntent, metadata: { booking_id: bookingId } }, 'refund-' + bookingId, account),

    // ---- abonnement van de salon bij het platform ----
    createSubscription: ({ slug, email, customer, successUrl, cancelUrl }) => call('POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      client_reference_id: slug,
      customer: customer || undefined,
      customer_email: customer ? undefined : email,
      locale: 'nl',
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: { salon: slug },
      subscription_data: { metadata: { salon: slug } },
      line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: price, recurring: { interval: 'month' }, product_data: { name: 'AfspraakKlaar abonnement (incl. btw)' } } }]
    }),
    getSubscription: (id) => call('GET', '/v1/subscriptions/' + encodeURIComponent(id)),
    billingPortal: (customer, returnUrl) => call('POST', '/v1/billing_portal/sessions', { customer, return_url: returnUrl }),

    // Controleert de Stripe-Signature-header (HMAC-SHA256 over "t.payload") en geeft het event terug.
    verifyWebhook(rawBody, header, toleranceSec = 300) {
      const secrets = [webhookSecret, connectWebhookSecret].filter(Boolean);
      if (!secrets.length) throw Object.assign(new Error('STRIPE_WEBHOOK_SECRET ontbreekt.'), { status: 503 });
      const parts = String(header || '').split(',').map((p) => p.trim().split('='));
      const t = (parts.find((p) => p[0] === 't') || [])[1];
      const sigs = parts.filter((p) => p[0] === 'v1').map((p) => p[1]);
      const bad = () => Object.assign(new Error('Ongeldige handtekening.'), { status: 400 });
      if (!t || !sigs.length || !/^\d+$/.test(t)) throw bad();
      const signed = (secret) => {
        const expected = crypto.createHmac('sha256', secret).update(t + '.').update(rawBody).digest();
        return sigs.some((s) => { const b = Buffer.from(s, 'hex'); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
      };
      if (!secrets.some(signed) || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) throw bad();
      let event;
      try { event = JSON.parse(rawBody.toString('utf8')); } catch { throw bad(); }
      // Wat met het geheim voor gekoppelde accounts is getekend, hoort bij zo'n account.
      if (!(webhookSecret && signed(webhookSecret)) && !event.account) throw bad();
      return event;
    }
  };
}

function getProvider(env = process.env) {
  const want = (env.PAYMENT_PROVIDER || '').toLowerCase();
  const key = (env.STRIPE_SECRET_KEY || '').trim();
  if (want === 'mock' || (!want && !key)) return mock;
  if (want && want !== 'stripe') throw new Error('Onbekende PAYMENT_PROVIDER "' + want + '". Kies "stripe" of "mock".');
  if (!/^(sk|rk)_(test|live)_/.test(key)) throw new Error('STRIPE_SECRET_KEY ontbreekt of is ongeldig (verwacht sk_test_… of sk_live_…).');
  return createStripe({
    secretKey: key,
    webhookSecret: (env.STRIPE_WEBHOOK_SECRET || '').trim(),
    connectWebhookSecret: (env.STRIPE_CONNECT_WEBHOOK_SECRET || '').trim(),
    apiBase: env.STRIPE_API_BASE,
    priceCents: Number(env.PLATFORM_PRICE_CENTS) || 0
  });
}

module.exports = { getProvider, createStripe, mock, MIN_DEPOSIT_CENTS };
