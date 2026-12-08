'use strict';
(function () {
  const { el, euro, dateNL, api, clear } = AK;
  const id = location.pathname.split('/')[2];
  const box = document.getElementById('box');
  (async () => {
    try {
      const b = await api('/api/bookings/' + id);
      clear(box);
      if (b.status !== 'pending') {
        box.append(el('p', { text: b.status === 'confirmed' ? 'Deze afspraak is al betaald.' : 'Deze betaling is niet meer actief (verlopen of geannuleerd).' }),
          el('a', { class: 'btn', href: `/b/${b.slug}?bevestiging=${b.id}`, text: 'Verder' }));
        return;
      }
      const msg = el('div', { role: 'alert' });
      const pay = el('button', { class: 'btn big', type: 'button', text: 'Betaal (demo)' });
      const cancel = el('button', { class: 'btn ghost', type: 'button', text: 'Annuleren' });
      async function go(result) {
        pay.disabled = cancel.disabled = true; clear(msg);
        try { const r = await api('/api/pay/' + id, { method: 'POST', body: { result } }); location.href = r.next; }
        catch (e) { pay.disabled = cancel.disabled = false; msg.append(el('p', { class: 'msg err', text: e.message })); }
      }
      pay.addEventListener('click', () => go('paid'));
      cancel.addEventListener('click', () => go('cancelled'));
      box.append(
        el('p', { class: 'demo-banner', text: 'Dit is een DEMO-betaalscherm. Er wordt geen echt geld verplaatst en er is geen bank betrokken.' }),
        el('p', { class: 'muted', text: 'Aanbetaling aan ' + b.business }),
        el('div', { class: 'amt', text: euro(b.deposit) }),
        el('p', { text: `${b.service} · ${dateNL(b.date)} om ${b.start}` }),
        el('p', { class: 'muted', text: 'Je hebt 10 minuten om af te ronden; daarna komt de tijd weer vrij.' }),
        msg, el('div', { class: 'stack' }, pay, cancel));
    } catch (e) { clear(box); box.append(el('p', { class: 'msg err', text: e.message })); }
  })();
})();
