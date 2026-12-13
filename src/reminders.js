'use strict';
// Mails aan klanten: herinneringen (24 uur en 1 uur ervoor), nabericht met reviewlink en wachtlijst-uitnodiging.
// Een verzonden-vlag per mail in de database voorkomt dubbel versturen, ook bij twee draaiende processen.
const store = require('./store');
const mail = require('./mail');
const { nowNL, toMin } = require('./slots');

const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const dateNL = (s) => new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(s + 'T12:00:00Z'));
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

const reminderText = (a, when) => ({
  subject: `Herinnering: je afspraak bij ${a.businessName} ${when}`,
  text: `Hoi ${a.name},\n\nDit is een herinnering aan je afspraak bij ${a.businessName}.\n\n${a.serviceName}\n${dateNL(a.date)} om ${a.start}\n\nKun je toch niet? Laat het de salon dan op tijd weten, dan kan iemand anders je plek krijgen.\n\nTot straks!`
});
const followupText = (a) => ({
  subject: `Bedankt voor je bezoek aan ${a.businessName}`,
  text: `Hoi ${a.name},\n\nBedankt voor je bezoek aan ${a.businessName}. Was je tevreden? Een korte review op Google helpt de salon enorm:\n\n${a.reviewUrl}\n\nTot de volgende keer!`
});
const inviteText = (w, businessName, link) => ({
  subject: `Er is een plek vrij bij ${businessName}`,
  text: `Hoi ${w.name},\n\nBij ${businessName} is mogelijk een plek vrijgekomen voor ${w.serviceName} op ${dateNL(w.date)}. Wie het eerst boekt, heeft de plek.\n\nBoek hier: ${link}\n\nGeen zin meer? Dan hoef je niets te doen.`
});

// Elke minuut aangeroepen. `now` is te overschrijven voor tests.
async function run(now = nowNL()) {
  if (!mail.enabled() && !process.env.MAIL_OUTBOX) return 0; // zonder mailinstelling niets claimen
  let sent = 0;
  const list = await store.reminderCandidates(addDays(now.date, -1), addDays(now.date, 2));
  for (const a of list) {
    const startIn = dayDiff(now.date, a.date) * 1440 + toMin(a.start) - now.minutes;
    const endIn = dayDiff(now.date, a.date) * 1440 + toMin(a.end) - now.minutes;
    const leadMin = startIn + (Date.now() - a.createdAt) / 60000; // hoe lang van tevoren er geboekt is
    const jobs = [];
    if (!a.r24 && startIn <= 1440) jobs.push(['r24', startIn > 60 && leadMin >= 1440 + 5 ? reminderText(a, 'morgen') : null]);
    if (!a.r1 && startIn <= 60) jobs.push(['r1', startIn > 0 && leadMin >= 65 ? reminderText(a, 'over een uur') : null]);
    if (!a.followup && endIn <= -120 && a.reviewUrl) jobs.push(['followup', followupText(a)]);
    for (const [kind, msg] of jobs) {
      if (!(await store.claimReminder(a.id, kind))) continue;
      if (!msg) continue; // te laat om nog zinvol te zijn: vlag staat, er gaat niets uit
      try { await mail.send({ to: a.email, ...msg }); sent++; }
      catch (e) { await store.releaseReminder(a.id, kind); console.error('Mail versturen mislukt (' + kind + ' ' + a.id + '):', e.message); }
    }
  }
  return sent;
}

function start(ms = 60e3) {
  const t = setInterval(() => run().catch((e) => console.error('Herinneringen mislukt:', e.message)), ms);
  t.unref();
  return t;
}

module.exports = { run, start, inviteText };
