'use strict';
// E-mail versturen. Met SMTP_HOST gezet gaat het via SMTP (poort 465 = TLS, anders STARTTLS als de server dat kan).
// Zonder SMTP_HOST wordt niets verstuurd: de mail komt in de log, en in het bestand MAIL_OUTBOX als dat gezet is (voor tests).
//   SMTP_HOST, SMTP_PORT (standaard 587), SMTP_USER, SMTP_PASS, MAIL_FROM (bijv. "AfspraakKlaar <info@jouwdomein.nl>")
const net = require('net');
const tls = require('tls');
const fs = require('fs');

const enabled = () => !!(process.env.SMTP_HOST || '').trim();
const fromAddress = () => (process.env.MAIL_FROM || '').trim() || 'AfspraakKlaar <noreply@localhost>';
const bareAddress = (s) => (s.match(/<([^>]+)>/) || [null, s])[1].trim();
const clean = (s) => String(s).replace(/[\r\n]+/g, ' ');

function build({ to, subject, text }) {
  const head = [
    'From: ' + clean(fromAddress()), 'To: ' + clean(to),
    'Subject: =?UTF-8?B?' + Buffer.from(clean(subject)).toString('base64') + '?=',
    'Date: ' + new Date().toUTCString(), 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'
  ].join('\r\n');
  return head + '\r\n\r\n' + Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
}

// Minimale SMTP-sessie: wacht op elk antwoord voordat de volgende opdracht gaat.
function smtp(message, to) {
  const host = process.env.SMTP_HOST.trim(), port = Number(process.env.SMTP_PORT) || 587;
  return new Promise((resolve, reject) => {
    let sock = port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '', waiting = null, done = false;
    const finish = (err) => { if (done) return; done = true; try { sock.destroy(); } catch { /* al dicht */ } err ? reject(err) : resolve(); };
    sock.setTimeout(20000, () => finish(new Error('SMTP-timeout')));
    const attach = () => {
      sock.on('error', finish);
      sock.on('data', (d) => {
        buf += d;
        const lines = buf.split('\r\n');
        const last = lines.filter(Boolean).pop() || '';
        if (buf.endsWith('\r\n') && /^\d{3} /.test(last) && waiting) { const w = waiting; waiting = null; const text = buf; buf = ''; w(text); }
      });
    };
    const reply = () => new Promise((r) => { waiting = r; });
    const cmd = async (line, ok) => {
      if (line) sock.write(line + '\r\n');
      const r = await reply();
      if (!r.startsWith(String(ok))) throw new Error('SMTP: ' + r.trim().slice(0, 120));
      return r;
    };
    attach();
    (async () => {
      const first = reply();
      await first;
      let caps = await cmd('EHLO afspraakklaar', 250);
      if (port !== 465 && /STARTTLS/i.test(caps)) {
        await cmd('STARTTLS', 220);
        sock.removeAllListeners('data');
        sock = tls.connect({ socket: sock, servername: host });
        sock.setTimeout(20000, () => finish(new Error('SMTP-timeout')));
        attach();
        caps = await cmd('EHLO afspraakklaar', 250);
      }
      if (process.env.SMTP_USER) {
        const b64 = (s) => Buffer.from(s).toString('base64');
        await cmd('AUTH LOGIN', 334); await cmd(b64(process.env.SMTP_USER), 334); await cmd(b64(process.env.SMTP_PASS || ''), 235);
      }
      await cmd('MAIL FROM:<' + bareAddress(fromAddress()) + '>', 250);
      await cmd('RCPT TO:<' + to + '>', 250);
      await cmd('DATA', 354);
      await cmd(message.replace(/^\./gm, '..') + '\r\n.', 250);
      try { sock.write('QUIT\r\n'); } catch { /* al dicht */ }
      finish();
    })().catch(finish);
  });
}

// Gooit bij een fout, zodat de aanroeper het later opnieuw kan proberen.
async function send({ to, subject, text }) {
  if (!enabled()) {
    console.log('[mail uit] aan ' + to + ': ' + subject);
    if (process.env.MAIL_OUTBOX) fs.appendFileSync(process.env.MAIL_OUTBOX, JSON.stringify({ to, subject, text }) + '\n');
    return;
  }
  await smtp(build({ to, subject, text }), to);
}

module.exports = { send, enabled };
