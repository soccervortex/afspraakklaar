'use strict';
// /api/stats: uit zonder token, afgeschermd met token, alleen tellingen.
const assert = require('assert');
const { startServer, ok } = require('./helpers');

(async () => {
  const off = await startServer({ SEED_DEMO: '1', STATS_TOKEN: '' });
  try {
    assert.equal((await off.j('/api/stats')).s, 404); ok('stats uit zonder STATS_TOKEN');
  } finally { off.stop(); }

  const TOKEN = 'test-token-' + Math.random().toString(36).slice(2);
  const S = await startServer({ SEED_DEMO: '1', STATS_TOKEN: TOKEN });
  const { j } = S;
  try {
    assert.equal((await j('/api/stats')).s, 401);
    assert.equal((await j('/api/stats', { headers: { Authorization: 'Bearer fout' } })).s, 401);
    assert.equal((await j('/api/stats', { headers: { Authorization: 'Bearer ' + TOKEN + 'x' } })).s, 401); ok('stats weigert zonder of met fout token');
    const auth = { headers: { Authorization: 'Bearer ' + TOKEN } };
    let r = await j('/api/stats', auth);
    assert.equal(r.s, 200); assert.deepEqual(r.b, { kappers: 0, boekingen: 0, betalingen: 0 }); ok('lege telling; demo-salon telt niet mee');
    const reg = await j('/api/auth/register', { method: 'POST', body: { email: 'stats@example.nl', password: 'Wachtwoord-123456', salonName: 'Statistiek Salon', city: 'Utrecht' } });
    assert(reg.s < 300, 'registratie: ' + reg.s);
    r = await j('/api/stats', auth);
    assert.equal(r.b.kappers, 1); ok('kapper geteld');
    assert.deepEqual(Object.keys(r.b).sort(), ['betalingen', 'boekingen', 'kappers']); assert(!/@|example/.test(JSON.stringify(r.b))); ok('alleen tellingen, geen persoonsgegevens');
    console.log('STATS-TESTS GESLAAGD');
  } catch (e) { console.error('FAAL', e.stack, '\n', S.log); process.exitCode = 1; } finally { S.stop(); }
})();
