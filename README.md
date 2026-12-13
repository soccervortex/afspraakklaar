# AfspraakKlaar

Online boeken met aanbetaling voor kappers en barbers. Live product: kappers maken een account, stellen diensten en openingstijden in, en klanten boeken via een eigen link (`/b/<salon>`) en betalen de aanbetaling met Stripe iDEAL. Alles in het Nederlands, Node.js zonder framework.

## Starten

```bash
npm install
npm start        # http://localhost:3000
npm test
```

Vereist Node.js 22.5 of nieuwer. Zonder `DATABASE_URL` gebruikt de app SQLite in `DATA_DIR`; met `DATABASE_URL=postgres://...` PostgreSQL. Het schema staat in `migrations/` en wordt bij het starten automatisch bijgewerkt.

## Instellingen (omgevingsvariabelen)

Zie `.env.example`. Zet nooit echte sleutels in de repo.

| Variabele | Standaard | Betekenis |
|---|---|---|
| `PORT` | `3000` | Poort |
| `BASE_URL` | | Publieke URL, voor Stripe-terugkeer, links in e-mails en de Secure-cookie |
| `TRUST_PROXY` | | `1` achter een reverse proxy |
| `DATABASE_URL` | SQLite in `DATA_DIR` | PostgreSQL-adres |
| `DATA_DIR` | `./data` | Map voor SQLite |
| `REQUIRE_PERSISTENT_DB` | | `1` = weiger te starten op SQLite zonder `DATA_DIR`/`DATABASE_URL` |
| `SEED_DEMO` | aan | `0` = geen demosalon aanmaken |
| `STRIPE_SECRET_KEY` | | Platformsleutel (Connect aan). Zonder sleutel: nagebootste betaling voor lokaal testen |
| `STRIPE_WEBHOOK_SECRET` | | Webhook "je eigen account" (abonnementen) |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | | Webhook "gekoppelde accounts" (aanbetalingen) |
| `PLATFORM_PRICE_CENTS` | `2299` | Maandprijs abonnement incl. btw (19 euro + 21% btw) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | | E-mail voor herinneringen en uitnodigingen. Zonder `SMTP_HOST` wordt er niets verstuurd |
| `BOOKING_RATE_LIMIT` | `10` | Boekpogingen per IP per 10 minuten |
| `STATS_TOKEN` | uit | Zet `GET /api/stats` aan (alleen tellingen), met `Authorization: Bearer <token>` |

## Wat het kan

- Klant kiest dienst, dag en tijd, vult gegevens in en betaalt de aanbetaling via iDEAL. De tijd is 10 minuten gereserveerd; daarna komt hij vrij. Dubbele boekingen worden server-side geweigerd.
- Kappers hebben een eigen account en dashboard: afspraken, diensten (prijs, duur, aanbetaling in %), openingstijden, wachtlijst, instellingen en uitbetaling.
- **Herinneringen**: de klant krijgt 24 uur en 1 uur voor de afspraak een e-mail. Een job (elke minuut) controleert dit; een verzonden-vlag per mail in de database voorkomt dubbel versturen. Is er korter van tevoren geboekt, dan gaat de te late herinnering niet uit.
- **No-show**: de kapper markeert een bevestigde afspraak in het dashboard als no-show (en kan dat ongedaan maken). Een klant met een no-show bij die salon (herkend op e-mailadres of telefoonnummer) moet bij een volgende boeking altijd een aanbetaling doen, ook als de salon die uit heeft staan (30% van de prijs, minimaal 0,50 euro).
- **Wachtlijst**: staat een dag vol, dan kan de klant zich aanmelden. In het dashboard nodigt de kapper met een klik de eerste uit; die krijgt een mail met een link die de dienst en dag al invult.
- **Google-review**: de kapper vult in Instellingen een reviewlink in. De klant krijgt die ongeveer 2 uur na de afspraak in een nabericht.

## Betalingen (Stripe)

Twee geldstromen, strikt gescheiden:

1. **Aanbetaling van een klant** gaat rechtstreeks naar het Stripe-account van de salon (Connect, direct charge). Stripe rekent de transactiekosten bij de salon.
2. **Abonnement van de salon** (19 euro per maand excl. btw, standaard 22,99 incl. btw via `PLATFORM_PRICE_CENTS`) gaat naar het platform.

Een salon kan pas boeken ontvangen als het abonnement loopt, en een aanbetaling vragen als het eigen Stripe-account gekoppeld is. Het bedrag van een bestaand abonnement in Stripe staat los van `PLATFORM_PRICE_CENTS` en moet in Stripe zelf worden aangepast.

Instellen in Stripe:

- Zet **Connect** aan.
- Webhook 1, "je eigen account": `/api/webhooks/stripe` met `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`. Geheim in `STRIPE_WEBHOOK_SECRET`.
- Webhook 2, "gekoppelde accounts": hetzelfde adres met `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `account.updated`. Geheim in `STRIPE_CONNECT_WEBHOOK_SECRET`.
- Stel het klantportaal (Billing) in voor de knop "Abonnement beheren".

De demosalon `demo-barbershop` (zonder eigenaar) gebruikt altijd de nagebootste betaling en verstuurt geen e-mail.

## Beveiliging

Invoer wordt server-side gevalideerd. Dynamische tekst gaat via `textContent` en er is een strikte Content-Security-Policy. Rate limiting op boeken, wachtlijst, betalen en inloggen. Wachtwoorden zijn gehasht, sessies staan in de database (alleen de hash van het token) en de cookie is `HttpOnly` en `SameSite=Strict`. Schrijvende API-aanroepen moeten JSON zijn. Rate limits staan in het geheugen en verdwijnen bij een herstart.

## Tijden

Alle tijden zijn in de tijdzone Europe/Amsterdam. De herinneringsjob rekent met de lokale kloktijd, dus rond de omschakeling naar zomer- of wintertijd kan een herinnering een uur afwijken.

## Testen

`npm test` start de server met een tijdelijke database en test boeken, accounts en isolatie, Stripe (met een nagebootste Stripe-API), SEO, statistieken, en de nieuwe functies (no-show, herinneringen, nabericht, wachtlijst).
