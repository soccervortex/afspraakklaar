'use strict';
// JSON-opslag met veilig schrijven (tijdelijk bestand + rename).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');
const PENDING_MINUTES = 10;

function seed() {
  const wd = { open: '09:00', close: '18:00' };
  return {
    businesses: {
      'demo-barbershop': {
        slug: 'demo-barbershop',
        name: 'Demo Barbershop',
        city: 'Utrecht',
        description: 'Knippen, baard trimmen en scheren in het hart van de stad. Dit is een demobedrijf.',
        services: [
          { id: 's1', name: 'Knippen heren', duration: 30, price: 2500, depositPercent: 30 },
          { id: 's2', name: 'Knippen + baard', duration: 45, price: 3500, depositPercent: 30 },
          { id: 's3', name: 'Baard trimmen', duration: 20, price: 1500, depositPercent: 25 },
          { id: 's4', name: 'Kinderen t/m 12 jaar', duration: 30, price: 1800, depositPercent: 20 }
        ],
        hours: {
          0: null,
          1: null,
          2: { ...wd },
          3: { ...wd },
          4: { open: '09:00', close: '21:00' },
          5: { ...wd },
          6: { open: '09:00', close: '16:00' }
        },
        appointments: []
      }
    }
  };
}

let db = null;

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(FILE)) {
    try {
      db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (!db || typeof db.businesses !== 'object') throw new Error('ongeldig formaat');
      return;
    } catch (e) {
      const bak = FILE + '.corrupt-' + Date.now();
      fs.renameSync(FILE, bak);
      console.error('Databestand onleesbaar, back-up opgeslagen als ' + bak);
    }
  }
  db = seed();
  save();
}

function save() {
  const tmp = FILE + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(db, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, FILE);
}

function expirePending(now = Date.now()) {
  let changed = false;
  for (const b of Object.values(db.businesses)) {
    for (const a of b.appointments) {
      if (a.status === 'pending' && a.expiresAt <= now) {
        a.status = 'expired';
        changed = true;
      }
    }
  }
  if (changed) save();
}

function getBusiness(slug) {
  if (!db) load();
  expirePending();
  return Object.prototype.hasOwnProperty.call(db.businesses, slug) ? db.businesses[slug] : null;
}

function findAppointment(id) {
  if (!db) load();
  expirePending();
  for (const b of Object.values(db.businesses)) {
    const a = b.appointments.find((x) => x.id === id);
    if (a) return { business: b, appointment: a };
  }
  return null;
}

const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');

module.exports = { load, save, getBusiness, findAppointment, newId, PENDING_MINUTES, DATA_DIR };
