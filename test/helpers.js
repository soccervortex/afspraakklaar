'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(env = {}) {
  const port = 3900 + Math.floor(Math.random() * 90);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-'));
  const base = 'http://127.0.0.1:' + port;
  const clean = { ...process.env }; for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_CONNECT_WEBHOOK_SECRET', 'PLATFORM_PRICE_CENTS', 'PAYMENT_PROVIDER', 'BASE_URL', 'STRIPE_API_BASE']) delete clean[k];
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...clean, PORT: port, DATA_DIR: dir, BOOKING_RATE_LIMIT: '200', ...env } });
  const o = { base, dir, log: '', srv };
  srv.stdout.on('data', (d) => (o.log += d)); srv.stderr.on('data', (d) => (o.log += d));
  for (let i = 0; i < 60; i++) { try { await fetch(base); break; } catch { await sleep(100); } }
  o.j = async (p, opt = {}) => {
    const r = await fetch(base + p, { ...opt, headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) }, body: opt.body === undefined ? undefined : (Buffer.isBuffer(opt.body) || typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body)) });
    let b = null; try { b = await r.json(); } catch {}
    return { s: r.status, b, h: r.headers };
  };
  o.stop = () => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); };
  return o;
}
const ok = (n) => console.log('  ok  ' + n);
// zoekt een datum met veel vrije tijden voor dienst s1 van de demo-salon, of van de opgegeven salon
async function findDate(S, slug, serviceId) {
  for (let i = 1; i < 14; i++) {
    const d = new Date(Date.now() + i * 86400000).toISOString().slice(0, 10);
    const slots = (await S.j(`/api/b/${slug}/slots?service=${serviceId}&date=${d}`)).b.slots;
    if (slots.length > 8) return { date: d, slots };
  }
  throw new Error('geen datum met vrije tijden');
}
module.exports = { startServer, ok, findDate, sleep };
