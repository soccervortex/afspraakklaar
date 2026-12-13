'use strict';
(function () {
  const { el, euro, dateNL, api, clear } = AK;
  const slug = location.pathname.split('/')[2];
  const app = document.getElementById('app');
  const st = { biz: null, service: null, date: '', time: '' };

  async function init() {
    const bevestiging = new URLSearchParams(location.search).get('bevestiging');
    try {
      st.biz = await api('/api/b/' + encodeURIComponent(slug));
    } catch (e) { app.append(el('p', { class: 'msg err', text: e.message })); return; }
    const ssr = document.getElementById('ssr-info'); if (ssr) ssr.remove();
    if (st.biz.demo) document.getElementById('demo-banner').classList.remove('hidden');
    document.title = 'Afspraak maken bij ' + st.biz.name + ' – AfspraakKlaar';
    document.getElementById('biz-name').textContent = st.biz.name;
    document.getElementById('biz-desc').textContent = st.biz.city + ' · ' + st.biz.description;
    if (bevestiging && /^[a-f0-9]{24}$/.test(bevestiging)) return showResult(bevestiging);
    if (st.biz.bookable === false) {
      app.append(el('div', { class: 'panel center' }, el('h2', { text: 'Online boeken is nog niet actief' }), el('p', { text: 'Neem even contact op met de salon om een afspraak te maken.' })));
      return;
    }
    const qs = new URLSearchParams(location.search);
    const pre = st.biz.services.find((s) => s.id === qs.get('dienst'));
    if (pre && /^\d{4}-\d{2}-\d{2}$/.test(qs.get('datum') || '')) { st.service = pre; st.date = qs.get('datum'); }
    render();
  }

  async function showResult(id) {
    clear(app);
    try {
      const b = await api('/api/bookings/' + id);
      const box = el('div', { class: 'panel center' });
      if (b.status === 'confirmed') {
        box.append(el('div', { class: 'check', 'aria-hidden': 'true', text: '✓' }), el('h2', { text: 'Je afspraak is bevestigd!' }),
          el('p', { text: `${b.name}, tot dan! ${b.service} bij ${b.business}.` }),
          el('div', { class: 'summary' }, el('dl', {},
            el('dt', { text: 'Wanneer' }), el('dd', { text: `${dateNL(b.date)}, ${b.start}–${b.end}` }),
            el('dt', { text: 'Prijs' }), el('dd', { text: euro(b.price) }),
            el('dt', { text: b.demo ? 'Aanbetaald (demo)' : 'Aanbetaald' }), el('dd', { text: euro(b.deposit) }),
            el('dt', { text: 'Rest op locatie' }), el('dd', { text: euro(b.price - b.deposit) }))),
          el('p', { class: 'muted', text: 'Referentie: ' + b.id.slice(0, 8).toUpperCase() + (b.demo ? ' · Dit is een demo; er is geen echte e-mail verstuurd en geen echt geld verplaatst.' : ' · Bewaar deze pagina of je referentie.') }),
          el('a', { class: 'btn ghost', href: '/b/' + encodeURIComponent(slug), text: 'Nog een afspraak maken' }));
      } else if (b.status === 'pending') {
        box.append(el('h2', { text: 'Betaling nog niet afgerond' }), el('p', { text: 'Rond je aanbetaling af om de afspraak te bevestigen.' }),
          el('a', { class: 'btn', href: b.payUrl || '/pay/' + b.id, text: 'Verder naar betalen' }));
      } else {
        box.append(el('h2', { text: b.status === 'expired' ? 'Betaaltijd verlopen' : 'Afspraak niet bevestigd' }),
          el('p', { text: 'Deze afspraak is niet doorgegaan en de tijd is weer vrij.' }),
          el('a', { class: 'btn', href: '/b/' + encodeURIComponent(slug), text: 'Opnieuw boeken' }));
      }
      app.append(box);
    } catch (e) { app.append(el('p', { class: 'msg err', text: e.message })); }
  }

  function render() {
    clear(app);
    // 1. Dienst
    const p1 = el('section', { class: 'panel' }, el('h2', {}, el('span', { class: 'n', text: '1' }), 'Kies een behandeling'));
    const list = el('div', { class: 'choices' });
    st.biz.services.forEach((s) => {
      list.append(el('button', {
        type: 'button', class: 'choice', 'aria-pressed': String(st.service && st.service.id === s.id),
        onclick: () => { st.service = s; st.time = ''; render(); if (st.date) loadSlots(); }
      }, el('span', {}, s.name, el('small', { text: `${s.duration} min · aanbetaling ${euro(s.deposit)} (${s.depositPercent}%)` })), el('strong', { text: euro(s.price) })));
    });
    p1.append(list); app.append(p1);

    // 2. Datum
    if (st.service) {
      const dateIn = el('input', { type: 'date', id: 'date', min: st.biz.today, value: st.date, required: true });
      const max = new Date(st.biz.today + 'T12:00:00Z'); max.setUTCDate(max.getUTCDate() + 90);
      dateIn.max = max.toISOString().slice(0, 10);
      dateIn.addEventListener('change', () => { st.date = dateIn.value; st.time = ''; render(); loadSlots(); });
      const p2 = el('section', { class: 'panel' }, el('h2', {}, el('span', { class: 'n', text: '2' }), 'Kies een dag en tijd'),
        el('div', { class: 'field' }, el('label', { for: 'date', text: 'Datum' }), dateIn),
        el('div', { id: 'slots', 'aria-live': 'polite' }));
      app.append(p2);
      if (st.date) loadSlots();
    }
    // 3. Gegevens
    if (st.service && st.date && st.time) app.append(form());
  }

  async function loadSlots() {
    const box = document.getElementById('slots');
    if (!box) return;
    clear(box);
    if (!st.date) return;
    box.append(el('p', { class: 'muted', text: 'Tijden laden…' }));
    try {
      const d = await api(`/api/b/${encodeURIComponent(slug)}/slots?service=${encodeURIComponent(st.service.id)}&date=${encodeURIComponent(st.date)}`);
      if (d.date !== st.date) return;
      clear(box);
      if (!d.slots.length) { box.append(el('p', { class: 'msg err', text: 'Geen vrije tijden op deze dag. Probeer een andere datum, of zet je op de wachtlijst.' }), waitlistForm()); return; }
      const g = el('div', { class: 'slots', role: 'group', 'aria-label': 'Beschikbare tijden' });
      d.slots.forEach((t) => g.append(el('button', { type: 'button', class: 'slot', 'aria-pressed': String(st.time === t), onclick: () => { st.time = t; render(); document.getElementById('name') && document.getElementById('name').focus(); } , text: t })));
      box.append(g);
    } catch (e) { clear(box); box.append(el('p', { class: 'msg err', text: e.message })); }
  }

  function waitlistForm() {
    const f = (id, label, type, ac) => el('div', { class: 'field' }, el('label', { for: 'w-' + id, text: label }),
      el('input', { id: 'w-' + id, name: id, type, autocomplete: ac, required: true }), el('div', { class: 'err', id: 'w-' + id + '-err', role: 'alert' }));
    const msg = el('div', { role: 'alert' });
    const btn = el('button', { class: 'btn', type: 'submit', text: 'Zet me op de wachtlijst' });
    const wf = el('form', { novalidate: true }, el('h3', { text: 'Wachtlijst' }),
      el('p', { class: 'muted', text: 'Komt er een plek vrij, dan stuurt de salon je een e-mail met een link om te boeken.' }),
      f('name', 'Naam', 'text', 'name'), f('email', 'E-mailadres', 'email', 'email'), f('phone', 'Telefoonnummer', 'tel', 'tel'), msg, btn);
    wf.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      wf.querySelectorAll('.err').forEach((n) => (n.textContent = '')); clear(msg); btn.disabled = true;
      try {
        await api(`/api/b/${encodeURIComponent(slug)}/waitlist`, { method: 'POST', body: { serviceId: st.service.id, date: st.date, name: wf.name.value, email: wf.email.value, phone: wf.phone.value } });
        const box = wf.parentNode; clear(box); box.append(el('p', { class: 'msg ok', role: 'status', text: 'Je staat op de wachtlijst voor ' + dateNL(st.date) + '. Je hoort van de salon als er een plek vrijkomt.' }));
      } catch (e) {
        btn.disabled = false;
        if (e.fields) for (const [k, v] of Object.entries(e.fields)) { const n = document.getElementById('w-' + k + '-err'); if (n) n.textContent = v; }
        msg.append(el('p', { class: 'msg err', text: e.message }));
      }
    });
    return el('div', { class: 'waitlist' }, wf);
  }

  function form() {
    const s = st.service;
    const f = (id, label, type, ac, hint) => el('div', { class: 'field' }, el('label', { for: id, text: label }),
      el('input', { id, name: id, type, autocomplete: ac, required: true, 'aria-describedby': id + '-err' }),
      hint ? el('div', { class: 'hint', text: hint }) : null, el('div', { class: 'err', id: id + '-err', role: 'alert' }));
    const msg = el('div', { id: 'form-msg', role: 'alert' });
    const btn = el('button', { class: 'btn big', type: 'submit', text: s.deposit > 0 ? `Betaal aanbetaling ${euro(s.deposit)}` : 'Afspraak bevestigen' });
    const form = el('form', { class: 'panel', novalidate: true },
      el('h2', {}, el('span', { class: 'n', text: '3' }), 'Jouw gegevens'),
      el('div', { class: 'summary' }, el('dl', {},
        el('dt', { text: 'Behandeling' }), el('dd', { text: s.name }),
        el('dt', { text: 'Moment' }), el('dd', { text: `${dateNL(st.date)}, ${st.time}` }),
        el('dt', { text: 'Totaalprijs' }), el('dd', { text: euro(s.price) }),
        el('dt', { text: 'Nu te betalen' }), el('dd', { text: euro(s.deposit) }))),
      f('name', 'Naam', 'text', 'name'), f('email', 'E-mailadres', 'email', 'email'), f('phone', 'Telefoonnummer', 'tel', 'tel', 'Bijvoorbeeld 06 12345678'),
      s.deposit === 0 ? el('p', { class: 'muted', text: 'Heb je eerder een afspraak gemist zonder af te zeggen? Dan is bij deze salon een aanbetaling verplicht.' }) : null,
      msg, btn);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      form.querySelectorAll('.err').forEach((n) => (n.textContent = ''));
      clear(msg);
      btn.disabled = true;
      try {
        const r = await api(`/api/b/${encodeURIComponent(slug)}/bookings`, { method: 'POST', body: { serviceId: s.id, date: st.date, time: st.time, name: form.name.value, email: form.email.value, phone: form.phone.value } });
        location.href = r.next;
      } catch (e) {
        btn.disabled = false;
        if (e.fields) for (const [k, v] of Object.entries(e.fields)) { const n = document.getElementById(k + '-err'); if (n) n.textContent = v; }
        msg.append(el('p', { class: 'msg err', text: e.message }));
        if (e.status === 409) { st.time = ''; render(); loadSlots(); }
      }
    });
    return form;
  }
  init();
})();
