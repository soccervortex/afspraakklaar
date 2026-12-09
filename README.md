# AfspraakKlaar

Online boeken **met aanbetaling** voor zelfstandige dienstverleners in Nederland. Eerste doelgroep: kappers en barbers.
Alles is in het Nederlands. Geen npm-afhankelijkheden: alleen ingebouwde Node.js-modules.

> ⚠️ **Dit is een demo.** De betaalstap is een nagebootste iDEAL-pagina. Er wordt **geen echt geld** verplaatst, er worden **geen e-mails** verstuurd en er zijn geen echte sleutels of geheimen.

## Starten

Vereist Node.js 18 of nieuwer.

```bash
npm start
```

Open daarna <http://localhost:3000>.

- Landingspagina: `/`
- Boekpagina van de demozaak: `/b/demo-barbershop`
- Dashboard voor de eigenaar: `/dashboard`

## Omgevingsvariabelen

| Variabele | Standaard | Betekenis |
|---|---|---|
| `PORT` | `3000` | Poort (de server luistert op `0.0.0.0`) |
| `ADMIN_PASSWORD` | `demo` | Wachtwoord voor `/dashboard`. **De standaardwaarde `demo` is alleen voor de demo. Zet altijd een eigen wachtwoord als je dit online zet.** |
| `DATA_DIR` | `./data` | Map voor `db.json` (wordt automatisch aangemaakt, staat in `.gitignore`) |
| `PAYMENT_PROVIDER` | `mock`, of `stripe` zodra `STRIPE_SECRET_KEY` gezet is | Betaalprovider |
| `BASE_URL` | – | Publieke URL (bijv. `https://afspraakklaar.stratahost.xyz`), gebruikt voor Stripe-terugkeer-URL's |
| `STRIPE_SECRET_KEY` | – | Stripe-sleutel van het platform (alleen als omgevingsvariabele) |
| `STRIPE_WEBHOOK_SECRET` | – | Webhook-geheim, "je eigen account" |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | – | Webhook-geheim, "gekoppelde accounts" |
| `PLATFORM_PRICE_CENTS` | `3509` | Maandprijs abonnement incl. btw |

Zie `.env.example`. Let op: alleen de demosalon (`demo-barbershop`) gebruikt altijd de nagebootste betaling; echte salons betalen via Stripe naar hun eigen account.
| `BOOKING_RATE_LIMIT` | `10` | Max. boekpogingen per IP per 10 minuten |
| `STATS_TOKEN` | – (uit) | Zet `GET /api/stats` aan (alleen tellingen: kappers, boekingen, betalingen); aanroepen met `Authorization: Bearer <token>` |
| `TRUST_PROXY` | – | Zet op `1` achter een reverse proxy (gebruikt `X-Forwarded-For`/`-Proto`, zet `Secure` op de cookie) |

## Wat werkt

- Klant kiest dienst, datum en een vrije tijd, vult naam, e-mail en telefoon in, "betaalt" de aanbetaling en ziet een bevestiging.
- Een tijd wordt direct gereserveerd zodra de klant naar de betaalstap gaat (10 minuten). Wordt er niet betaald, dan komt de tijd vanzelf weer vrij.
- Dubbele boekingen en overlappende afspraken worden server-side geweigerd.
- Dashboard: afspraken bekijken en annuleren, diensten beheren (naam, duur, prijs, aanbetaling in %), openingstijden per weekdag.
- Opslag in `data/db.json`, veilig weggeschreven (tijdelijk bestand + `rename`). Bij eerste start wordt de demozaak `demo-barbershop` aangemaakt.

## Beveiliging

Invoer wordt server-side gevalideerd. De pagina's tonen alle dynamische tekst via `textContent` (geen `innerHTML`) en er is een strikte Content-Security-Policy zonder inline scripts of stijlen. Rate limiting op boeken, betalen en inloggen. De sessiecookie is `HttpOnly` en `SameSite=Strict`. Schrijvende API-aanroepen moeten JSON zijn.

## Mollie later inpluggen

`src/payments.js` is de betaalprovider-interface: `createPayment({ bookingId, amountCents, description, redirectUrl })` geeft `{ providerId, checkoutUrl }` terug. Voeg een Mollie-implementatie toe met dezelfde vorm, een webhook-route die de afspraak op `confirmed` zet, en kies hem via `PAYMENT_PROVIDER`. De demo-route `/api/pay/:id` werkt alleen met de mock-provider.

## Wat is demo / nog niet gebouwd

- Nagebootste betaling, geen e-mail of sms.
- Eén bedrijf in het dashboard (`demo-barbershop`); aanmelden van nieuwe bedrijven bestaat nog niet.
- Sessies en rate limits staan in het geheugen en verdwijnen bij een herstart.
- Alle tijden zijn in de tijdzone Europe/Amsterdam.

## Testen

```bash
npm test
```

Start de server met een tijdelijke datamap en test boeken, dubbele boekingen, validatie, betaling, dashboard en rate limiting.

## Betalingen (met Stripe)

Er zijn twee geldstromen, strikt gescheiden:

1. **Aanbetaling van een klant** gaat rechtstreeks naar het Stripe-account van de salon (Stripe Connect, *direct charge*). Het platform raakt dat geld niet aan; Stripe rekent de transactiekosten bij de salon.
2. **Abonnement van de salon** (standaard € 35,09 per maand = € 29 + 21% btw, `PLATFORM_PRICE_CENTS`) gaat naar het account van het platform.

Een salon kan pas online boekingen ontvangen als zijn abonnement loopt, en een aanbetaling vragen als zijn Stripe-account gekoppeld is.

Instellen in Stripe:

- Zet **Connect** aan.
- Webhook 1, "je eigen account": `/api/webhooks/stripe` met `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Geheim in `STRIPE_WEBHOOK_SECRET`.
- Webhook 2, "gekoppelde accounts": hetzelfde adres met `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `account.updated`. Geheim in `STRIPE_CONNECT_WEBHOOK_SECRET`.
- Stel het **klantportaal** (Billing) in, voor de knop "Abonnement beheren".

