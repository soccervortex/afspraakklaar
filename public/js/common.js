'use strict';
// Kleine hulpfuncties. Alle dynamische tekst gaat via textContent (geen innerHTML) tegen XSS.
window.AK = {
  el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return e;
  },
  euro(c) { return new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(c / 100); },
  dateNL(s) {
    const d = new Date(s + 'T12:00:00Z');
    return new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  },
  async api(url, opts = {}) {
    const o = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
    if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
    let r;
    try { r = await fetch(url, o); } catch { throw Object.assign(new Error('Geen verbinding met de server.'), { status: 0 }); }
    let data = {};
    try { data = await r.json(); } catch { /* leeg */ }
    if (!r.ok) throw Object.assign(new Error(data.error || 'Er ging iets mis.'), { status: r.status, fields: data.fields });
    return data;
  },
  clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
};
