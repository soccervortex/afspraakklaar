'use strict';
// SEO: meta-tags, JSON-LD, robots.txt en sitemap.xml. Geen afhankelijkheid van accounts of betalingen.
const DEFAULT_BASE = 'https://afspraakklaar.stratahost.xyz';
const SITE = 'AfspraakKlaar';

const baseUrl = () => ((process.env.BASE_URL || '').trim().replace(/\/+$/, '')) || DEFAULT_BASE;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsonLd = (obj) => '<script type="application/ld+json">' + JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026') + '</script>';

// Bouwt het hoofdstuk <head>-deel dat op de plek van <!--SEO--> komt.
function head({ title, description, path = '/', noindex = false, ld = null, type = 'website' }) {
  const base = baseUrl();
  const url = base + path;
  const image = base + '/og-image.png';
  const out = [`<title>${esc(title)}</title>`];
  if (description) out.push(`<meta name="description" content="${esc(description)}">`);
  out.push(`<meta name="robots" content="${noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large'}">`);
  if (!noindex) {
    out.push(`<link rel="canonical" href="${esc(url)}">`);
    out.push(
      `<meta property="og:site_name" content="${SITE}">`, `<meta property="og:locale" content="nl_NL">`,
      `<meta property="og:type" content="${type}">`, `<meta property="og:title" content="${esc(title)}">`,
      `<meta property="og:description" content="${esc(description)}">`, `<meta property="og:url" content="${esc(url)}">`,
      `<meta property="og:image" content="${esc(image)}">`, `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="630">`, `<meta property="og:image:alt" content="${SITE}: online boeken met aanbetaling voor kappers">`,
      `<meta name="twitter:card" content="summary_large_image">`, `<meta name="twitter:title" content="${esc(title)}">`,
      `<meta name="twitter:description" content="${esc(description)}">`, `<meta name="twitter:image" content="${esc(image)}">`
    );
    if (ld) out.push(jsonLd(ld));
  }
  out.push('<link rel="icon" href="/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="/favicon.png" sizes="48x48" type="image/png">', '<link rel="apple-touch-icon" href="/apple-touch-icon.png">', '<meta name="theme-color" content="#4f46e5">');
  return out.join('\n');
}

const PAGES = {
  home: () => head({
    title: 'AfspraakKlaar: online boeken met aanbetaling voor kappers en barbers',
    description: 'Minder no-shows door aanbetaling via iDEAL. Eigen boekingslink voor je kapsalon of barbershop, nooit dubbel geboekt. €29 per maand.',
    path: '/',
    ld: [
      { '@context': 'https://schema.org', '@type': 'Organization', name: SITE, url: baseUrl() + '/', logo: baseUrl() + '/favicon.png' },
      { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE, url: baseUrl() + '/', inLanguage: 'nl-NL' },
      {
        '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: SITE, applicationCategory: 'BusinessApplication', operatingSystem: 'Web',
        url: baseUrl() + '/', inLanguage: 'nl-NL',
        description: 'Online boekingstool met aanbetaling voor kappers en barbers.',
        offers: { '@type': 'Offer', price: '29.00', priceCurrency: 'EUR', url: baseUrl() + '/#prijs' }
      }
    ]
  }),
  dashboard: () => head({ title: 'Dashboard | AfspraakKlaar', description: '', noindex: true, path: '/dashboard' }),
  pay: () => head({ title: 'Aanbetaling | AfspraakKlaar', description: '', noindex: true }),
  notFound: () => head({ title: 'Pagina niet gevonden | AfspraakKlaar', description: '', noindex: true }),
  salon: (b) => {
    const path = '/b/' + b.slug;
    const where = b.city ? ` in ${b.city}` : '';
    const services = (b.services || []).slice(0, 12);
    const desc = `Boek online een afspraak bij ${b.name}${where}. ` + (services.length ? 'Kies je behandeling: ' + services.slice(0, 4).map((s) => s.name).join(', ') + '. ' : '') + 'Snel en veilig betalen met iDEAL.';
    const ld = {
      '@context': 'https://schema.org', '@type': 'HairSalon', name: b.name, url: baseUrl() + path, inLanguage: 'nl-NL',
      description: b.description || `Online een afspraak maken bij ${b.name}.`, image: baseUrl() + '/og-image.png',
      currencyAccepted: 'EUR', paymentAccepted: 'iDEAL'
    };
    if (b.city) ld.address = { '@type': 'PostalAddress', addressLocality: b.city, addressCountry: 'NL' };
    if (services.length) {
      ld.hasOfferCatalog = {
        '@type': 'OfferCatalog', name: 'Behandelingen',
        itemListElement: services.map((s) => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name: s.name }, price: (Number(s.price) / 100).toFixed(2), priceCurrency: 'EUR' }))
      };
    }
    return head({ title: `Afspraak maken bij ${b.name}${where} | AfspraakKlaar`, description: desc.slice(0, 300), path, ld, type: 'website' });
  }
};

const eur = (c) => '€\u00a0' + (Number(c) / 100).toFixed(2).replace('.', ',');
const mins = (m) => Number(m) + ' min';

// Server-side inhoud van de salonpagina, zodat zoekmachines ook zonder JavaScript echte tekst zien.
// Alle waarden gaan door esc(). booking.js haalt #ssr-info weg zodra de boekingsmodule geladen is.
function salonContent(b) {
  const where = b.city ? ` in ${b.city}` : '';
  const desc = [b.city, b.description].filter(Boolean).join(' · ');
  const rows = (b.services || []).map((s) => {
    const dep = Math.round((Number(s.price) * Number(s.depositPercent || 0)) / 100);
    return `<li><strong>${esc(s.name)}</strong>: ${esc(mins(s.duration))}, ${esc(eur(s.price))}` +
      (dep > 0 ? `, aanbetaling ${esc(eur(dep))}` : ', geen aanbetaling') + '</li>';
  }).join('');
  const info = '<section id="ssr-info" class="panel">' +
    `<h2>Diensten en prijzen${esc(where)}</h2>` +
    (rows ? `<ul>${rows}</ul>` : '<p>De diensten van deze salon volgen binnenkort.</p>') +
    `<p>Boek online een afspraak bij ${esc(b.name)}${esc(where)}. Je betaalt de aanbetaling veilig met iDEAL en de rest op locatie.</p>` +
    '</section>';
  return { '<!--BIZ_NAME-->': esc(b.name), '<!--BIZ_DESC-->': esc(desc), '<!--SSR-->': info };
}

const robotsTxt = () => [
  'User-agent: *', 'Allow: /', 'Disallow: /dashboard', 'Disallow: /api/', 'Disallow: /pay/', 'Disallow: /admin', 'Disallow: /login', 'Disallow: /*?bevestiging=', '',
  `Sitemap: ${baseUrl()}/sitemap.xml`, ''
].join('\n');

const sitemapXml = (slugs) => {
  const urls = ['/', ...slugs.map((s) => '/b/' + s)];
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${esc(baseUrl() + u)}</loc><changefreq>${u === '/' ? 'monthly' : 'weekly'}</changefreq><priority>${u === '/' ? '1.0' : '0.6'}</priority></url>`).join('\n') + '\n</urlset>\n';
};

module.exports = { PAGES, salonContent, robotsTxt, sitemapXml, baseUrl };
