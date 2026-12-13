'use strict';
(function () {
  const { el, euro, dateNL, api, clear } = AK;
  const $ = (id) => document.getElementById(id);
  const DAYS = ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const STATUS = { confirmed: ['Bevestigd', 'ok'], expired: ['Verlopen', 'err'], pending: ['Wacht op betaling', 'warn'], cancelled: ['Geannuleerd', 'err'], no_show: ['No-show', 'err'] };
  let data = null;
  let opened = false;

  async function load() {
    try { data = await api('/api/admin/data'); } catch (e) {
      if (e.status === 401) { $('login').classList.remove('hidden'); $('dash').classList.add('hidden'); $('logout').classList.add('hidden'); return; }
      $('login').classList.remove('hidden'); $('login-msg').append(el('p', { class: 'msg err', text: e.message })); return;
    }
    $('login').classList.add('hidden'); $('dash').classList.remove('hidden'); $('logout').classList.remove('hidden');
    $('dash-title').textContent = data.business.name;
    $('dash-user').textContent = 'Ingelogd als ' + data.user.email;
    const link = $('biz-link'); link.href = '/b/' + data.business.slug; link.classList.remove('hidden');
    renderBilling(); renderAppts(); renderServices(); renderHours(); renderWaitlist(); renderSettings();
  }

  // Twee losse dingen: je klanten betalen jou, en jij betaalt je abonnement.
  function renderBilling() {
    const root = $('p-pay'); clear(root);
    const bill = data.billing;
    $('t-pay').classList.toggle('hidden', !bill || !bill.needed);
    if (!bill || !bill.needed) return;
    const panel = el('section', { class: 'panel' }, el('h2', { text: 'Uitbetaling' }));
    const go = (label, path, quiet) => el('button', { class: 'btn small' + (quiet ? ' ghost' : ''), type: 'button', text: label, onclick: async () => {
      try { location.href = (await api(path, { method: 'POST', body: {} })).url; } catch (e) { note(panel, e.message); }
    } });
    const line = (title, done, text, button) => el('div', { class: 'field' },
      el('strong', { text: title + ' ' }), el('span', { class: 'badge ' + (done ? 'ok' : 'warn'), text: done ? 'In orde' : 'Nog doen' }),
      el('p', { class: 'muted', text }), button);
    panel.append(line('1. Geld van je klanten', bill.ready,
      bill.ready ? 'Aanbetalingen komen rechtstreeks op je eigen Stripe-account. Je bankrekening en uitbetalingen beheer je daar.' : 'Koppel je eigen Stripe-account en vul daar je bankrekening in. Aanbetalingen gaan dan rechtstreeks naar jou; Stripe rekent zijn transactiekosten bij jou.',
      bill.ready ? el('a', { class: 'btn small ghost', href: 'https://dashboard.stripe.com', target: '_blank', rel: 'noopener', text: 'Open mijn Stripe' }) : go(bill.connected ? 'Koppeling afmaken' : 'Stripe koppelen', '/api/admin/stripe/connect')));
    panel.append(line('2. Je abonnement', bill.subscribed,
      bill.subscribed ? 'Je abonnement loopt.' : euro(bill.priceCents) + ' per maand (incl. btw), maandelijks opzegbaar. Zonder abonnement kunnen klanten niet boeken.',
      bill.subscribed ? (bill.canManage ? go('Abonnement beheren', '/api/admin/stripe/portal', true) : null) : go('Abonnement starten', '/api/admin/stripe/subscribe')));
    root.append(panel);
    // Zolang er nog iets open staat, begin je hier.
    if (!opened && !(bill.ready && bill.subscribed)) showTab('pay');
    opened = true;
  }

  async function startSessionFlow(path, body, msgBox) {
    clear(msgBox);
    try { await api(path, { method: 'POST', body }); load(); return true; }
    catch (e) {
      if (e.fields) for (const [k, v] of Object.entries(e.fields)) { const n = document.getElementById(k + '-err'); if (n) n.textContent = v; }
      msgBox.append(el('p', { class: 'msg err', text: e.message })); return false;
    }
  }
  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (await startSessionFlow('/api/auth/login', { email: $('l-email').value, password: $('l-pw').value }, $('login-msg'))) $('l-pw').value = '';
  });
  $('reg-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    document.querySelectorAll('#reg-form .err').forEach((n) => (n.textContent = ''));
    if (await startSessionFlow('/api/auth/register', { salonName: $('r-salon').value, city: $('r-city').value, email: $('r-email').value, password: $('r-pw').value }, $('reg-msg'))) $('r-pw').value = '';
  });
  let registering = false;
  function setMode(reg) {
    registering = reg;
    $('login-form').classList.toggle('hidden', reg); $('reg-form').classList.toggle('hidden', !reg);
    $('auth-title').textContent = reg ? 'Account maken voor je salon' : 'Inloggen';
    $('switch-auth').textContent = reg ? 'Heb je al een account? Log in' : 'Nog geen account? Maak er een aan';
  }
  $('switch-auth').addEventListener('click', () => setMode(!registering));
  if (location.hash === '#registreren') setMode(true);
  $('logout').addEventListener('click', async () => { await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {}); location.reload(); });

  const tabs = ['appts', 'svc', 'wait', 'hours', 'set', 'pay'];
  function showTab(t) {
    tabs.forEach((x) => { $('t-' + x).setAttribute('aria-selected', String(x === t)); $('p-' + x).classList.toggle('hidden', x !== t); });
  }
  tabs.forEach((t) => $('t-' + t).addEventListener('click', () => showTab(t)));

  function note(parent, text, ok) { const old = parent.querySelector('.note'); if (old) old.remove(); parent.prepend(el('p', { class: 'note msg ' + (ok ? 'ok' : 'err'), role: 'alert', text })); }

  function renderAppts() {
    const root = $('p-appts'); clear(root);
    const upcoming = data.appointments.filter((a) => a.date >= data.today && a.status !== 'cancelled');
    const rest = data.appointments.filter((a) => !(a.date >= data.today && a.status !== 'cancelled')).reverse();
    root.append(el('div', { class: 'cards' }, 
      el('div', { class: 'card' }, el('strong', { text: String(upcoming.filter((a) => a.status === 'confirmed').length) }), ' bevestigde afspraken op komst'),
      el('div', { class: 'card' }, el('strong', { text: euro(upcoming.filter((a) => a.status === 'confirmed').reduce((s, a) => s + a.deposit, 0)) }), data.demo ? ' aan aanbetalingen (demo)' : ' aan aanbetalingen')));
    root.append(table('Aankomende afspraken', upcoming, true), table('Eerdere en geannuleerde afspraken', rest, false));
  }
  function table(title, rows, canCancel) {
    const wrap = el('section', { class: 'panel' }, el('h2', { text: title }));
    if (!rows.length) { wrap.append(el('p', { class: 'muted', text: 'Geen afspraken.' })); return wrap; }
    const tb = el('tbody');
    rows.forEach((a) => {
      const [label, cls] = STATUS[a.status] || [a.status, ''];
      const act = el('td');
      if (canCancel) act.append(el('button', { class: 'btn small danger', type: 'button', text: 'Annuleren', 'aria-label': 'Afspraak van ' + a.name + ' annuleren', onclick: async () => {
        if (!confirm('Afspraak van ' + a.name + ' annuleren? De tijd komt weer vrij.')) return;
        try { await api('/api/admin/appointments/' + a.id + '/cancel', { method: 'POST', body: {} }); await load(); } catch (e) { note(wrap, e.message); }
      } }));
      if (a.status === 'confirmed' && a.date <= data.today) act.append(el('button', { class: 'btn small danger', type: 'button', text: 'No-show', 'aria-label': a.name + ' als no-show markeren', onclick: async () => {
        if (!confirm(a.name + ' als no-show markeren? Bij een volgende boeking moet deze klant verplicht een aanbetaling doen.')) return;
        try { await api('/api/admin/appointments/' + a.id + '/noshow', { method: 'POST', body: {} }); await load(); } catch (e) { note(wrap, e.message); }
      } }));
      if (a.status === 'no_show') act.append(el('button', { class: 'btn small ghost', type: 'button', text: 'Ongedaan maken', onclick: async () => {
        try { await api('/api/admin/appointments/' + a.id + '/undo-noshow', { method: 'POST', body: {} }); await load(); } catch (e) { note(wrap, e.message); }
      } }));
      tb.append(el('tr', {}, el('td', { text: dateNL(a.date) + ' ' + a.start + '–' + a.end }), el('td', { text: a.serviceName }),
        el('td', {}, a.name, el('br'), el('small', { class: 'muted', text: a.email + ' · ' + a.phone })),
        el('td', { text: euro(a.deposit) + ' / ' + euro(a.price) }), el('td', {}, el('span', { class: 'badge ' + cls, text: label })), act));
    });
    wrap.append(el('div', { class: 'table-scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Wanneer', 'Dienst', 'Klant', 'Aanbetaling / prijs', 'Status', ''].map((h) => el('th', { text: h })))), tb)));
    return wrap;
  }

  function renderServices() {
    const root = $('p-svc'); clear(root);
    const list = el('section', { class: 'panel' }, el('h2', { text: 'Diensten' }));
    data.services.forEach((s) => list.append(serviceForm(s)));
    root.append(list);
    const add = el('section', { class: 'panel' }, el('h2', { text: 'Nieuwe dienst toevoegen' }), serviceForm(null));
    root.append(add);
  }
  function serviceForm(s) {
    const v = s || { name: '', duration: 30, price: 2500, depositPercent: 30 };
    const uid = 'f' + Math.random().toString(36).slice(2, 8);
    const inp = (key, label, type, val, extra = {}) => el('div', {}, el('label', { for: uid + key, text: label }), el('input', { id: uid + key, type, value: val, required: true, ...extra }));
    const name = inp('n', 'Naam', 'text', v.name, { maxlength: '60' });
    const dur = inp('d', 'Duur (min)', 'number', v.duration, { min: '5', max: '480', step: '5' });
    const price = inp('p', 'Prijs (€)', 'number', (v.price / 100).toFixed(2), { min: '0', max: '1000', step: '0.01' });
    const pct = inp('c', 'Aanbetaling (%)', 'number', v.depositPercent, { min: '0', max: '100', step: '1' });
    const f = el('form', { class: 'form-grid' }, name, dur, price, pct);
    const body = () => ({ name: name.querySelector('input').value, duration: Number(dur.querySelector('input').value), price: Math.round(Number(price.querySelector('input').value.replace(',', '.')) * 100), depositPercent: Number(pct.querySelector('input').value) });
    f.append(el('button', { class: 'btn small', type: 'submit', text: s ? 'Opslaan' : 'Toevoegen' }));
    if (s) f.append(el('button', { class: 'btn small danger', type: 'button', text: 'Verwijderen', onclick: async () => {
      if (!confirm('Dienst "' + s.name + '" verwijderen? Bestaande afspraken blijven staan.')) return;
      try { await api('/api/admin/services/' + s.id, { method: 'DELETE' }); await load(); } catch (e) { note(f.parentNode, e.message); }
    } }));
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await api(s ? '/api/admin/services/' + s.id : '/api/admin/services', { method: s ? 'PUT' : 'POST', body: body() });
        await load(); if (!s) $('t-svc').click();
      } catch (e) { note(f.parentNode, e.message); }
    });
    return el('div', { class: s ? 'svc-row' : '' }, f);
  }

  // Per dag en dienst: wie wacht er, en met een klik de eerste uitnodigen.
  function renderWaitlist() {
    const root = $('p-wait'); clear(root);
    const panel = el('section', { class: 'panel' }, el('h2', { text: 'Wachtlijst' }));
    const waiting = data.waitlist.filter((w) => w.status === 'waiting');
    if (!waiting.length) panel.append(el('p', { class: 'muted', text: 'Niemand op de wachtlijst. Klanten kunnen zich aanmelden op een dag zonder vrije tijden.' }));
    const groups = new Map();
    waiting.forEach((w) => { const k = w.date + '|' + w.serviceId; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(w); });
    groups.forEach((list) => {
      const first = list[0];
      const btn = el('button', { class: 'btn small', type: 'button', text: 'Eerste uitnodigen', onclick: async () => {
        btn.disabled = true;
        try { const r = await api('/api/admin/waitlist/invite', { method: 'POST', body: { date: first.date, serviceId: first.serviceId } }); await load(); showTab('wait'); note($('p-wait').firstChild, r.invited + ' is uitgenodigd.', true); }
        catch (e) { btn.disabled = false; note(panel, e.message); }
      } });
      panel.append(el('div', { class: 'field' }, el('strong', { text: dateNL(first.date) + ': ' + first.serviceName + ' ' }), el('span', { class: 'badge warn', text: list.length + ' wachtend' }),
        el('p', { class: 'muted', text: list.map((w) => w.name + ' (' + w.email + ' · ' + w.phone + ')').join(', ') }), btn));
    });
    const invited = data.waitlist.filter((w) => w.status === 'invited');
    if (invited.length) panel.append(el('p', { class: 'muted', text: 'Al uitgenodigd: ' + invited.map((w) => w.name + ' (' + dateNL(w.date) + ')').join(', ') }));
    root.append(panel);
  }

  function renderSettings() {
    const root = $('p-set'); clear(root);
    const inp = el('input', { id: 'review-url', type: 'url', maxlength: '300', placeholder: 'https://g.page/r/...', value: data.settings.reviewUrl });
    const panel = el('section', { class: 'panel' }, el('h2', { text: 'Instellingen' }),
      el('div', { class: 'field' }, el('label', { for: 'review-url', text: 'Google-reviewlink' }), inp,
        el('div', { class: 'hint', text: 'Klanten krijgen deze link in een bericht na hun afspraak. Leeg laten = geen nabericht.' })),
      el('button', { class: 'btn', type: 'button', text: 'Opslaan', onclick: async () => {
        try { await api('/api/admin/settings', { method: 'PUT', body: { reviewUrl: inp.value } }); data.settings.reviewUrl = inp.value.trim(); note(panel, 'Instellingen opgeslagen.', true); } catch (e) { note(panel, e.message); }
      } }));
    root.append(panel);
  }

  function renderHours() {
    const root = $('p-hours'); clear(root);
    const panel = el('section', { class: 'panel' }, el('h2', { text: 'Openingstijden' }));
    const rows = {};
    DAY_ORDER.forEach((d) => {
      const h = data.hours[d];
      const open = el('input', { type: 'time', value: h ? h.open : '09:00', 'aria-label': DAYS[d] + ' open', required: true });
      const close = el('input', { type: 'time', value: h ? h.close : '18:00', 'aria-label': DAYS[d] + ' dicht', required: true });
      const closed = el('input', { type: 'checkbox', id: 'cl' + d, checked: !h });
      const sync = () => { open.disabled = close.disabled = closed.checked; };
      closed.addEventListener('change', sync); sync();
      rows[d] = { open, close, closed };
      panel.append(el('div', { class: 'hours-row' }, el('strong', { text: DAYS[d] }), open, close, el('label', { class: 'chk', for: 'cl' + d }, closed, 'Gesloten')));
    });
    panel.append(el('button', { class: 'btn', type: 'button', text: 'Openingstijden opslaan', onclick: async () => {
      const hours = {};
      DAY_ORDER.forEach((d) => { const r = rows[d]; hours[d] = r.closed.checked ? null : { open: r.open.value, close: r.close.value }; });
      try { await api('/api/admin/hours', { method: 'PUT', body: { hours } }); note(panel, 'Openingstijden opgeslagen.', true); } catch (e) { note(panel, e.message); }
    } }));
    root.append(panel);
  }
  load();
})();
