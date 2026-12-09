'use strict';
const assert = require('assert');
const { startServer, ok } = require('./helpers');
(async () => {
  const S = await startServer({ BASE_URL: 'https://voorbeeld.nl' });
  try {
    const get = (p) => fetch(S.base + p);
    let r = await get('/robots.txt'); let t = await r.text();
    assert.equal(r.status, 200); assert(r.headers.get('content-type').startsWith('text/plain'));
    assert(t.includes('Sitemap: https://voorbeeld.nl/sitemap.xml') && t.includes('Disallow: /dashboard') && t.includes('Disallow: /api/')); ok('robots.txt');
    r = await get('/sitemap.xml'); t = await r.text();
    assert.equal(r.status, 200); assert(r.headers.get('content-type').startsWith('application/xml'));
    assert(t.includes('<loc>https://voorbeeld.nl/</loc>') && t.includes('/b/demo-barbershop') && !t.includes('dashboard')); ok('sitemap.xml');
    t = await (await get('/')).text();
    assert(t.includes('rel="canonical" href="https://voorbeeld.nl/"') && t.includes('og:image') && t.includes('twitter:card') && t.includes('SoftwareApplication') && t.includes('lang="nl"')); ok('landingspagina meta');
    r = await get('/b/demo-barbershop'); t = await r.text();
    assert(t.includes('HairSalon') && t.includes('Demo Barbershop') && t.includes('index, follow') && !r.headers.get('x-robots-tag')); ok('salonpagina meta');
    assert(/<h1[^>]*>Demo Barbershop<\/h1>/.test(t) && !t.includes('Laden…') && t.includes('<li><strong>') && /€\u00a0\d+,\d{2}/.test(t) && t.includes('iDEAL') && /aanbetaling/.test(t)); ok('salonpagina bevat inhoud zonder JavaScript');
    r = await get('/b/bestaat-niet'); assert.equal(r.status, 404); assert(/noindex/.test(r.headers.get('x-robots-tag'))); ok('onbekende slug geeft 404');
    r = await get('/b/demo-barbershop?bevestiging=1'); assert(/noindex/.test(r.headers.get('x-robots-tag'))); ok('bevestiging noindex');
    r = await get('/dashboard'); t = await r.text(); assert(/noindex/.test(r.headers.get('x-robots-tag')) && t.includes('noindex')); ok('dashboard noindex');
    r = await get('/b/bestaat-niet'); t = await r.text(); assert.equal(r.status, 404); assert(t.includes('noindex')); ok('404 noindex');
    for (const f of ['/og-image.png', '/favicon.png', '/favicon.svg', '/apple-touch-icon.png']) assert.equal((await get(f)).status, 200); ok('afbeeldingen');
  } finally { S.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
