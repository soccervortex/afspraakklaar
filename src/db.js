'use strict';
// Database-laag: PostgreSQL via DATABASE_URL, anders SQLite (node:sqlite) in DATA_DIR.
// SQL wordt geschreven met $1, $2, ... placeholders; voor SQLite wordt dat omgezet naar ?1, ?2.
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

function isPostgresUrl(u) { return /^postgres(ql)?:\/\//i.test(u || ''); }

async function openPostgres(url) {
  let pg;
  try { pg = require('pg'); } catch { throw new Error('Pakket "pg" ontbreekt. Draai "npm install".'); }
  pg.types.setTypeParser(20, (v) => Number(v)); // BIGINT => number
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX) || 10 });
  pool.on('error', (e) => console.error('Databasefout (pool):', e.message));
  const wrap = (c) => ({
    async query(sql, params = []) { const r = await c.query(sql, params); return { rows: r.rows, count: r.rowCount }; }
  });
  return {
    kind: 'postgres',
    ...wrap(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(wrap(c));
        await c.query('COMMIT');
        return out;
      } catch (e) { try { await c.query('ROLLBACK'); } catch { /* verbinding stuk */ } throw e; }
      finally { c.release(); }
    },
    close: () => pool.end()
  };
}

async function openSqlite(file) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('SQLite vereist Node.js 22.5 of nieuwer. Gebruik anders PostgreSQL via DATABASE_URL.'); }
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const run = (sql, params) => {
    const s = sql.replace(/\$(\d+)/g, '?$1');
    const st = raw.prepare(s);
    if (/^\s*(select|with)\b/i.test(s) || /\breturning\b/i.test(s)) { const rows = st.all(...params); return { rows, count: rows.length }; }
    const r = st.run(...params);
    return { rows: [], count: Number(r.changes) };
  };
  // Alle queries lopen via één rij, zodat een transactie nooit door andere queries wordt onderbroken.
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
  return {
    kind: 'sqlite',
    query: (sql, params = []) => serial(() => run(sql, params)),
    tx: (fn) => serial(async () => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn({ query: async (sql, params = []) => run(sql, params) });
        raw.exec('COMMIT');
        return out;
      } catch (e) { try { raw.exec('ROLLBACK'); } catch { /* al teruggedraaid */ } throw e; }
    }),
    close: () => serial(() => raw.close())
  };
}

async function open() {
  const url = process.env.DATABASE_URL;
  if (isPostgresUrl(url)) { console.log('Database: PostgreSQL (DATABASE_URL)'); return openPostgres(url); }
  if (url && !/^sqlite:/i.test(url)) console.warn('WAARSCHUWING: DATABASE_URL is gezet maar is geen postgres://-adres; genegeerd.');
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const file = url && /^sqlite:/i.test(url) ? url.replace(/^sqlite:(\/\/)?/i, '') : path.join(dataDir, 'afspraakklaar.sqlite');
  const persistent = !!process.env.DATA_DIR || (url && /^sqlite:/i.test(url));
  console.log(`Database: SQLite (${file})`);
  console.warn('WAARSCHUWING: geen DATABASE_URL (PostgreSQL) gezet; de server gebruikt SQLite.' + (persistent
    ? ' Zorg dat DATA_DIR/het bestand op een permanent volume staat, anders verdwijnen accounts bij een redeploy.'
    : ' Het bestand staat in de containermap en gaat bij een redeploy VERLOREN (accounts, afspraken, sessies). Zet DATABASE_URL of mount een volume en zet DATA_DIR.'));
  if (process.env.REQUIRE_PERSISTENT_DB === '1' && !persistent) throw new Error('REQUIRE_PERSISTENT_DB=1 maar geen DATABASE_URL of DATA_DIR gezet; weiger te starten op tijdelijke opslag.');
  return openSqlite(file);
}

// Draait alle nog niet toegepaste migraties uit /migrations (bestandsnaam = volgorde).
async function migrate(db) {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
  const done = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const applied = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const statements = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8')
      .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
      .split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
    await db.tx(async (t) => {
      for (const s of statements) await t.query(s);
      await t.query('INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)', [f, Date.now()]);
    });
    applied.push(f);
  }
  return applied;
}

module.exports = { open, migrate };
