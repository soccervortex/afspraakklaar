'use strict';
// Betaalprovider-interface. Een provider levert:
//   createPayment({ bookingId, amountCents, description, redirectUrl }) -> { providerId, checkoutUrl }
//   (optioneel) getStatus(providerId) -> 'paid' | 'open' | 'failed' | 'cancelled'
//
// Mollie later inpluggen: maak src/mollie.js met dezelfde twee functies (POST /v2/payments
// met amount, description, redirectUrl, webhookUrl; checkoutUrl = _links.checkout.href),
// zet PAYMENT_PROVIDER=mollie en MOLLIE_API_KEY in de omgeving, en bevestig de afspraak in
// een webhook-route op basis van getStatus(). Er staan hier GEEN echte sleutels.

const mock = {
  name: 'mock',
  async createPayment({ bookingId }) {
    return { providerId: 'mock_' + bookingId, checkoutUrl: '/pay/' + bookingId };
  },
  async getStatus() { return 'open'; }
};

function getProvider() {
  const name = (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase();
  if (name === 'mock') return mock;
  throw new Error('Onbekende PAYMENT_PROVIDER "' + name + '". Alleen "mock" is ingebouwd.');
}

module.exports = { getProvider };
