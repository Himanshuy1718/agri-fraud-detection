// Seed the database with realistic demo data and PLANTED fraud.
//
//   npm run seed:reset   -> roll back + re-apply migrations, then seed (safe to re-run)
//   npm run seed         -> seed an empty database (refuses if users already exist)
//
// A seeded random generator makes every run produce the same data.
// The planted fraud is written to scripts/planted_fraud.json; Phase 3 uses it to
// measure how much of it the fraud engine catches (precision / recall).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { config } from '../src/config.js';
import { ISSUED_US_SQL, certificatePayload, sign } from '../src/lib/signing.js';
import { roadKm } from '../src/lib/geo.js';
import { migrateDown, migrateUp } from '../migrations/migrate.js';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(SCRIPTS_DIR, 'planted_fraud.json');
const DEMO_FILE = path.join(SCRIPTS_DIR, 'demo_users.md');

const DEMO_PASSWORD = 'demo1234'; // demo accounts only, see scripts/demo_users.md
const EMAIL_DOMAIN = 'agritrust.demo';
const WINDOW_START = Date.UTC(2026, 7, 1, 6); // completed journeys: Aug-Nov 2026
const RECENT_START = Date.UTC(2026, 11, 2, 6); // in-progress batches: early Dec
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NORMAL_BATCHES = 480;

// crop: [max yield kg/ha, max weight loss % per step, max weight gain % per step]
const CROPS = {
  wheat: [6000, 3, 1], rice: [7000, 3, 1], tomato: [50000, 10, 1],
  onion: [35000, 6, 1], potato: [40000, 6, 1], grape: [30000, 8, 1],
};

// [farm name, lat, lon, crops]. Farm i belongs to farmer i.
const FARMS = [
  ['Nashik Grape & Onion Farm', 19.9975, 73.7898, ['grape', 'onion']],
  ['Ludhiana Wheat Fields', 30.9010, 75.8573, ['wheat', 'potato']],
  ['Karnal Basmati Farm', 29.6857, 76.9905, ['rice', 'wheat']],
  ['Indore Potato Farm', 22.7196, 75.8577, ['potato', 'onion']],
  ['Kolar Tomato Farm', 13.1360, 78.1292, ['tomato']],
  ['Jalgaon Onion Farm', 21.0077, 75.5626, ['onion']],
  ['Agra Potato Farm', 27.1767, 78.0081, ['potato']],
  ['Belagavi Tomato Farm', 15.8497, 74.4977, ['tomato']],
  // The last two are planted MASS_BALANCE frauds: tiny land, huge output.
  ['Raipur Rice Plot', 21.2514, 81.6296, ['rice']],
  ['Sangli Tomato Plot', 16.8524, 74.5815, ['tomato']],
];
const NORMAL_FARMS = 8;
// farm index: [crop, area ha, number of batches, kg per batch]
const MASS_BALANCE_FARMS = { 8: ['rice', 1.0, 4, 5000], 9: ['tomato', 0.5, 10, 6000] };

const WAREHOUSES = [
  ['Pune Cold Storage', 18.5204, 73.8567],
  ['Indore Agri Warehouse', 22.7533, 75.8937],
  ['Delhi Narela Warehouse', 28.8526, 77.0929],
];
const MARKETS = [
  ['Mumbai Vashi APMC', 19.0771, 72.9986],
  ['Delhi Azadpur Mandi', 28.7077, 77.1747],
  ['Bengaluru Yeshwanthpur Market', 13.0280, 77.5400],
  ['Hyderabad Bowenpally Market', 17.4710, 78.4810],
  ['Ahmedabad Jamalpur Market', 23.0170, 72.5850],
  ['Kolkata Koley Market', 22.5650, 88.3700],
  ['Chennai Koyambedu Market', 13.0694, 80.1948],
  ['Jaipur Muhana Mandi', 26.8100, 75.7500],
];

const FIRST_NAMES = ['Aarav', 'Vivaan', 'Aditya', 'Ishaan', 'Kabir', 'Rohan', 'Arjun', 'Sai', 'Ananya', 'Diya',
  'Priya', 'Kavya', 'Meera', 'Neha', 'Pooja', 'Rahul', 'Suresh', 'Ramesh', 'Vikram', 'Manoj', 'Sunita', 'Lakshmi',
  'Gopal', 'Harish', 'Imran', 'Farhan', 'Gurpreet', 'Simran', 'Deepak', 'Anil', 'Nikhil', 'Tanvi', 'Yash'];
const LAST_NAMES = ['Sharma', 'Patil', 'Reddy', 'Singh', 'Kumar', 'Iyer', 'Desai', 'Khan', 'Gupta', 'Naidu',
  'Joshi', 'Verma', 'Kulkarni', 'Gill', 'Das'];

// [role key prefix, role, count]
const USER_GROUPS = [
  ['admin', 'ADMIN', 1], ['analyst', 'ANALYST', 2], ['inspector', 'INSPECTOR', 10],
  ['transporter', 'TRANSPORTER', 4], ['warehouse', 'WAREHOUSE', 3], ['farmer', 'FARMER', 10], ['buyer', 'BUYER', 3],
];
const BIASED_INSPECTOR = 9; // inspector10 gives almost everyone grade A

// How many of each planted fraud
const N_IMPOSSIBLE_TRAVEL = 6;
const N_WEIGHT_ANOMALY = 8;
const N_DOUBLE_DELIVERY = 4;
const N_CERT_REUSE = 5;
const N_OVERSOLD = 4;

// ------------------------------------------------------------ seeded random numbers
// mulberry32: a tiny deterministic generator (Math.random cannot be seeded)
function makeRng(seed) {
  let a = seed >>> 0;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randrange = (n) => Math.floor(random() * n);
  return {
    random,
    uniform: (lo, hi) => lo + (hi - lo) * random(),
    randrange,
    choice: (arr) => arr[randrange(arr.length)],
    sample(arr, k) { // k distinct items
      const copy = [...arr];
      for (let i = 0; i < k; i++) {
        const j = i + randrange(copy.length - i);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy.slice(0, k);
    },
  };
}
const rng = makeRng(42);

// ------------------------------------------------------------ helpers
const coords = ([kind, i]) => {
  const row = { farm: FARMS, wh: WAREHOUSES, mkt: MARKETS }[kind][i];
  return [row[1], row[2]];
};
const dist = (a, b) => roadKm(...coords(a), ...coords(b));
const round2 = (x) => Math.round(x * 100) / 100;

/** Normal weight loss for one step: well inside the crop's allowed limit. */
const lose = (weight, crop) => round2(weight * (1 - rng.uniform(0, CROPS[crop][1] * 0.35) / 100));

// ------------------------------------------------------------ planning
function planBatches() {
  const specs = [];
  for (let n = 0; n < NORMAL_BATCHES; n++) {
    const farm = rng.randrange(NORMAL_FARMS);
    const r = rng.random();
    const stage = r < 0.04 ? 'created' : r < 0.08 ? 'in_storage' : r < 0.11 ? 'in_transit' : 'completed';
    const [start, spanDays] = stage === 'completed' ? [WINDOW_START, 116] : [RECENT_START, 6];
    specs.push({
      farm,
      crop: rng.choice(FARMS[farm][3]),
      weight: Math.round(rng.uniform(800, 6000) / 10) * 10,
      harvest: start + rng.uniform(0, spanDays) * DAY,
      stage,
      tags: new Set(),
    });
  }
  for (const [farm, [crop, , count, kg]] of Object.entries(MASS_BALANCE_FARMS)) {
    for (let n = 0; n < count; n++) {
      specs.push({
        farm: Number(farm), crop,
        weight: Math.round((kg * rng.uniform(0.95, 1.05)) / 10) * 10,
        harvest: WINDOW_START + rng.uniform(0, 116) * DAY,
        stage: 'completed', tags: new Set(['MASS_BALANCE']),
      });
    }
  }

  specs.sort((a, b) => a.harvest - b.harvest);
  specs.forEach((s, i) => {
    s.code = `AGR-${new Date(s.harvest).getUTCFullYear()}-${String(i + 1).padStart(5, '0')}`;
  });

  // Pick separate sets of completed normal batches to carry planted fraud
  const pool = specs.filter((s) => s.stage === 'completed' && s.farm < NORMAL_FARMS);
  const picks = rng.sample(pool, N_IMPOSSIBLE_TRAVEL + N_WEIGHT_ANOMALY + N_DOUBLE_DELIVERY + 2 * N_CERT_REUSE + N_OVERSOLD);
  let next = 0;
  for (const [tag, count] of [['IMPOSSIBLE_TRAVEL', N_IMPOSSIBLE_TRAVEL], ['WEIGHT_ANOMALY', N_WEIGHT_ANOMALY],
    ['DOUBLE_DELIVERY', N_DOUBLE_DELIVERY], ['CERT_REUSE_SOURCE', N_CERT_REUSE], ['CERT_REUSE_TARGET', N_CERT_REUSE],
    ['OVERSOLD', N_OVERSOLD]]) {
    for (let n = 0; n < count; n++) picks[next++].tags.add(tag);
  }
  return specs;
}

/** One transport leg: PICKED_UP + SHIPPED at the origin; the caller adds the arrival event. */
function addLeg(s, from, to, t, weight, fast = false) {
  const distance = dist(from, to);
  const transporter = rng.randrange(4);
  const pickup = t + rng.uniform(2, 20) * HOUR;
  const shipped = pickup + 0.5 * HOUR;
  const travelHours = fast
    ? distance / rng.uniform(250, 700) // planted fraud: 250-700 km/h, impossible for a truck
    : distance / rng.uniform(35, 60) + rng.uniform(0.5, 3); // realistic: 35-60 km/h plus stops
  const leg = { from, to, distance, shippedAt: shipped, deliveredAt: shipped + travelHours * HOUR, transporter };
  s.legs.push(leg);
  const legNo = s.legs.length - 1;
  s.events.push(['PICKED_UP', from, weight, pickup, ['transporter', transporter], legNo]);
  s.events.push(['SHIPPED', from, null, shipped, ['transporter', transporter], legNo]);
  return leg;
}

/** Split a total into n parts (multiples of 10 kg; the last part takes the rest). */
function splitInto(total, n) {
  const cuts = Array.from({ length: n }, () => rng.uniform(0.5, 1.5));
  const sum = cuts.reduce((a, b) => a + b, 0);
  const parts = cuts.map((c) => Math.floor((total * c) / sum / 10) * 10);
  parts[n - 1] = round2(total - parts.slice(0, -1).reduce((a, b) => a + b, 0));
  return parts;
}

/**
 * Purchases at the market. Most batches go to one buyer; some are split between two or
 * three buyers; some are only partly sold. Planted OVERSOLD batches "sell" 35-80% more
 * than they weighed: produce from elsewhere sold under this batch's name.
 */
function planSales(s, weight, t, mktLoc) {
  const r = rng.random();
  let parts;
  if (s.tags.has('OVERSOLD')) parts = splitInto(weight * rng.uniform(1.35, 1.8), rng.choice([2, 3]));
  else if (r < 0.6) parts = [weight];
  else if (r < 0.85) parts = splitInto(weight, rng.choice([2, 3]));
  else parts = splitInto(weight * rng.uniform(0.4, 0.85), rng.choice([1, 2]));
  let at = t;
  for (const kg of parts) {
    at += rng.uniform(2, 30) * HOUR;
    s.events.push(['SOLD', mktLoc, null, at, ['buyer', rng.randrange(3)], null, { kg }]);
  }
  const sold = parts.reduce((a, b) => a + b, 0);
  s.status = sold >= weight * 0.995 ? 'SOLD' : 'DELIVERED';
}

/** Fill in a batch's shipments (legs) and events according to its stage and fraud tags. */
function buildJourney(s) {
  const farmLoc = ['farm', s.farm];
  s.legs = [];
  s.events = [['CREATED', farmLoc, s.weight, s.harvest, ['farmer', s.farm], null]];
  let w = s.weight;
  let t = s.harvest;
  if (s.stage === 'created') { s.status = 'CREATED'; return; }

  let here = farmLoc;
  if (s.stage === 'in_storage' || rng.random() < 0.6) {
    const wh = WAREHOUSES.map((_, i) => i).reduce((best, i) => (dist(farmLoc, ['wh', i]) < dist(farmLoc, ['wh', best]) ? i : best));
    const whLoc = ['wh', wh];
    t = addLeg(s, here, whLoc, t, w).deliveredAt;
    w = lose(w, s.crop);
    s.events.push(['STORED_IN', whLoc, w, t, ['warehouse', wh], null]);
    if (s.stage === 'in_storage') { s.status = 'IN_STORAGE'; return; }
    t += rng.uniform(1, 6) * DAY;
    w = lose(w, s.crop);
    s.events.push(['STORED_OUT', whLoc, w, t, ['warehouse', wh], null]);
    here = whLoc;
  }

  const fast = s.tags.has('IMPOSSIBLE_TRAVEL');
  // Impossible-travel batches go to the farthest market so the trip is clearly long
  const market = fast
    ? MARKETS.map((_, i) => i).reduce((best, i) => (dist(here, ['mkt', i]) > dist(here, ['mkt', best]) ? i : best))
    : rng.randrange(MARKETS.length);
  const mktLoc = ['mkt', market];
  const leg = addLeg(s, here, mktLoc, t, w, fast);
  t = leg.deliveredAt;
  if (s.stage === 'in_transit') { leg.deliveredAt = null; s.status = 'IN_TRANSIT'; return; }

  w = lose(w, s.crop);
  if (s.tags.has('WEIGHT_ANOMALY')) {
    // Half gain weight (dilution / stones), half lose a lot (theft)
    w = round2(w * (rng.random() < 0.5 ? rng.uniform(1.12, 1.20) : rng.uniform(0.65, 0.75)));
  }
  s.events.push(['DELIVERED', mktLoc, w, t, ['transporter', leg.transporter], s.legs.length - 1]);
  s.status = 'DELIVERED';

  if (s.tags.has('OVERSOLD') || rng.random() < 0.7) planSales(s, w, t, mktLoc);
  if (s.tags.has('DOUBLE_DELIVERY')) {
    // The same batch "delivered" again to another market a few days later
    const other = rng.choice(MARKETS.map((_, i) => i).filter((i) => i !== market));
    s.events.push(['DELIVERED', ['mkt', other], w, t + rng.uniform(1, 3) * DAY,
      ['transporter', (leg.transporter + 1) % 4], null]);
  }
}

/**
 * Nothing may happen in the future. The in-progress batches start in early December and
 * can run a few days, so on an earlier date part of a journey could lie ahead of the real
 * clock (the API would then refuse to deliver it). Such a journey is moved back as a whole:
 * the gaps between its events stay the same, so no fraud rule is affected.
 */
function keepInPast(s) {
  const limit = Date.now() - 2 * HOUR;
  const times = [...s.events.map((e) => e[3]), ...s.legs.flatMap((l) => [l.shippedAt, l.deliveredAt])].filter((t) => t != null);
  const shift = Math.max(...times) - limit;
  if (shift <= 0) return;
  s.harvest -= shift;
  for (const e of s.events) e[3] -= shift;
  for (const l of s.legs) {
    l.shippedAt -= shift;
    if (l.deliveredAt != null) l.deliveredAt -= shift;
  }
}

/** About 80% of batches get a certificate; inspector10 is biased towards grade A. */
function planCertificates(specs) {
  const aRate = Array.from({ length: 10 }, () => rng.uniform(0.28, 0.42));
  for (const s of specs) {
    s.cert = null;
    if (s.tags.has('CERT_REUSE_TARGET')) continue; // gets a copied certificate later
    if (!s.tags.has('CERT_REUSE_SOURCE') && rng.random() >= 0.8) continue;
    const inspector = rng.random() < 0.12 ? BIASED_INSPECTOR : rng.randrange(9);
    let grade;
    if (inspector === BIASED_INSPECTOR) {
      grade = rng.random() < 0.95 ? 'A' : 'B';
    } else {
      const r = rng.random();
      grade = r < aRate[inspector] ? 'A' : r < aRate[inspector] + 0.45 ? 'B' : 'C';
    }
    const issued = s.harvest + rng.uniform(4, 40) * HOUR;
    const fakePdf = `seed-certificate-pdf|${s.code}|${rng.random()}`;
    s.cert = { inspector, grade, issued, hash: crypto.createHash('sha256').update(fakePdf).digest('hex') };
  }
}

// ------------------------------------------------------------ database
async function main() {
  if (process.argv.includes('--reset')) {
    console.log('Resetting schema (migrations down, then up)...');
    await migrateDown(config.databaseUrl);
    await migrateUp(config.databaseUrl);
  }

  const client = new pg.Client({ connectionString: config.databaseUrl });
  await client.connect();
  const insert = async (sql, params) => (await client.query(`${sql} RETURNING id`, params)).rows[0].id;
  const count = async (table) => Number((await client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  try {
    if ((await count('users')) > 0) {
      throw new Error('Database already has data. Re-run with: npm run seed:reset');
    }

    console.log('Planning data...');
    const specs = planBatches();
    specs.forEach(buildJourney);
    specs.forEach(keepInPast);
    planCertificates(specs);

    await client.query('BEGIN');

    console.log('Inserting users...');
    const pwHash = await bcrypt.hash(DEMO_PASSWORD, 10);
    const allNames = FIRST_NAMES.flatMap((f) => LAST_NAMES.map((l) => `${f} ${l}`));
    const names = rng.sample(allNames, USER_GROUPS.reduce((n, g) => n + g[2], 0));
    const userIds = {};
    const demoRows = [];
    for (const [prefix, role, n] of USER_GROUPS) {
      for (let i = 0; i < n; i++) {
        const email = `${n === 1 ? prefix : `${prefix}${i + 1}`}@${EMAIL_DOMAIN}`;
        const name = names[demoRows.length];
        userIds[`${prefix}:${i}`] = await insert(
          'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)', [name, email, pwHash, role]);
        demoRows.push([email, role, name]);
      }
    }
    const uid = ([kind, i]) => userIds[`${kind}:${i}`];

    // Two self sign-ups waiting for the admin's approval (Users page)
    const PENDING_SIGNUPS = [
      ['Meena Patil', 'meena.patil', 'FARMER', '+91 98220 41736', 'Onion farmer near Lasalgaon, 3 ha. 7/12 land record no. 418/2.'],
      ['Arif Traders', 'arif.traders', 'BUYER', '+91 99300 12874', 'Wholesale buyer at Vashi APMC, licence MUM-APMC-22871.'],
    ];
    for (const [name, user, role, phone, note] of PENDING_SIGNUPS) {
      await insert(`INSERT INTO users (name, email, password_hash, role, status, phone, signup_note)
        VALUES ($1, $2, $3, $4, 'PENDING', $5, $6)`, [name, `${user}@${EMAIL_DOMAIN}`, pwHash, role, phone, note]);
    }

    console.log('Inserting locations, crops, farms...');
    const locIds = {};
    const lid = ([kind, i]) => locIds[`${kind}:${i}`];
    for (const [i, [name, lat, lon]] of FARMS.entries()) {
      locIds[`farm:${i}`] = await insert(
        `INSERT INTO locations (name, type, lat, lon, managed_by) VALUES ($1, 'FARM', $2, $3, $4)`,
        [name, lat, lon, uid(['farmer', i])]);
    }
    for (const [i, [name, lat, lon]] of WAREHOUSES.entries()) {
      locIds[`wh:${i}`] = await insert(
        `INSERT INTO locations (name, type, lat, lon, managed_by) VALUES ($1, 'WAREHOUSE', $2, $3, $4)`,
        [name, lat, lon, uid(['warehouse', i])]);
    }
    for (const [i, [name, lat, lon]] of MARKETS.entries()) {
      locIds[`mkt:${i}`] = await insert(`INSERT INTO locations (name, type, lat, lon) VALUES ($1, 'MARKET', $2, $3)`,
        [name, lat, lon]);
    }
    for (const [crop, [maxYield, maxLoss, maxGain]] of Object.entries(CROPS)) {
      await client.query('INSERT INTO crop_profiles VALUES ($1, $2, $3, $4)', [crop, maxYield, maxLoss, maxGain]);
    }

    const farmIds = {};
    for (const [i, [name]] of FARMS.entries()) {
      farmIds[i] = await insert('INSERT INTO farms (farmer_id, location_id, name, acreage_ha) VALUES ($1, $2, $3, 1)',
        [uid(['farmer', i]), lid(['farm', i]), name]);
    }
    // Land per crop: honest farms produce about 45% of the maximum possible yield
    const totals = new Map();
    for (const s of specs) {
      const key = `${s.farm}|${s.crop}`;
      totals.set(key, (totals.get(key) ?? 0) + s.weight);
    }
    for (const [key, total] of [...totals.entries()].sort()) {
      const [farm, crop] = [Number(key.split('|')[0]), key.split('|')[1]];
      const area = MASS_BALANCE_FARMS[farm]
        ? MASS_BALANCE_FARMS[farm][1]
        : Math.ceil((total / (CROPS[crop][0] * 0.45)) * 10) / 10 + 1;
      await client.query('INSERT INTO farm_crops VALUES ($1, $2, $3)', [farmIds[farm], crop, area]);
    }
    await client.query('UPDATE farms f SET acreage_ha = (SELECT sum(area_ha) FROM farm_crops fc WHERE fc.farm_id = f.id)');

    console.log(`Inserting ${specs.length} batches with shipments and events...`);
    const ts = (ms) => (ms == null ? null : new Date(ms));
    for (const s of specs) {
      s.id = await insert(
        `INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, status, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [s.code, farmIds[s.farm], s.crop, s.weight, new Date(s.harvest).toISOString().slice(0, 10), s.status,
          uid(['farmer', s.farm]), ts(s.harvest)]);
      s.shipmentIds = [];
      for (const leg of s.legs) {
        s.shipmentIds.push(await insert(
          `INSERT INTO shipments (batch_id, transporter_id, from_location_id, to_location_id, distance_km,
                                  shipped_at, delivered_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [s.id, uid(['transporter', leg.transporter]), lid(leg.from), lid(leg.to), leg.distance,
            ts(leg.shippedAt), ts(leg.deliveredAt), ts(leg.shippedAt)]));
      }
      s.saleRows = [];
      for (const [type, loc, weight, when, who, legNo, sale] of s.events) {
        const eventId = await insert(
          `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by,
                                     shipment_id, note, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [s.id, type, lid(loc), weight, ts(when), uid(who), legNo == null ? null : s.shipmentIds[legNo],
            sale ? `${sale.kg} kg bought` : null, ts(when)]);
        if (sale) s.saleRows.push({ kg: sale.kg, when, who, loc, eventId });
      }
    }

    // Each purchase becomes a lot of its own (a child batch). Some lots bought by buyer1,
    // the wholesaler, are partly sold on to the other two buyers (retailers), so lots form
    // trees two levels deep for trace and recall.
    console.log('Inserting sales and the lots they became...');
    const insertSale = async (parent, sale, n) => {
      const code = `${parent.code}-${n}`;
      const lotId = await insert(
        `INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, status, created_by,
                              created_at, parent_batch_id)
         VALUES ($1, $2, $3, $4, $5, 'DELIVERED', $6, $7, $8)`,
        [code, parent.farmId, parent.crop, sale.kg, parent.harvestDate, uid(sale.who), ts(sale.when), parent.id]);
      await client.query(
        `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, note, created_at)
         VALUES ($1, 'CREATED', $2, $3, $4, $5, $6, $4)`,
        [lotId, lid(sale.loc), sale.kg, ts(sale.when), uid(sale.who), `Lot bought from ${parent.code}`]);
      await client.query(
        `INSERT INTO sales (batch_id, buyer_id, quantity_kg, location_id, sold_at, event_id, lot_batch_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $5)`,
        [parent.id, uid(sale.who), sale.kg, lid(sale.loc), ts(sale.when), sale.eventId, lotId]);
      return { id: lotId, code };
    };
    for (const s of specs) {
      const parent = { id: s.id, code: s.code, farmId: farmIds[s.farm], crop: s.crop,
        harvestDate: new Date(s.harvest).toISOString().slice(0, 10) };
      for (const [i, sale] of s.saleRows.entries()) {
        const lot = await insertSale(parent, sale, i + 1);
        const resaleAt = sale.when + rng.uniform(1, 3) * DAY;
        if (sale.who[1] !== 0 || s.tags.has('OVERSOLD') || rng.random() >= 0.3 || resaleAt > Date.now() - 2 * HOUR) continue;
        const kg = Math.floor((sale.kg * rng.uniform(0.3, 0.6)) / 10) * 10;
        const retailer = ['buyer', 1 + rng.randrange(2)];
        const eventId = await insert(
          `INSERT INTO batch_events (batch_id, event_type, location_id, event_time, recorded_by, note, created_at)
           VALUES ($1, 'SOLD', $2, $3, $4, $5, $3)`, [lot.id, lid(sale.loc), ts(resaleAt), uid(retailer), `${kg} kg bought`]);
        await insertSale({ ...parent, id: lot.id, code: lot.code }, { kg, when: resaleAt, who: retailer, loc: sale.loc, eventId }, 1);
      }
    }

    console.log('Inserting certificates...');
    const certSql = `INSERT INTO certificates (batch_id, inspector_id, grade, issued_at, valid_until, cert_hash,
                                               s3_key, created_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $4)`;
    for (const s of specs) {
      if (!s.cert) continue;
      const c = s.cert;
      c.id = await insert(certSql, [s.id, uid(['inspector', c.inspector]), c.grade, ts(c.issued),
        ts(c.issued + 180 * DAY), c.hash, `seed/certificates/${s.code}.pdf`]);
    }
    // Planted CERT_REUSE: copy each source certificate's file onto a target batch
    const sources = specs.filter((s) => s.tags.has('CERT_REUSE_SOURCE'));
    const targets = specs.filter((s) => s.tags.has('CERT_REUSE_TARGET'));
    const reusePairs = [];
    for (const [i, src] of sources.entries()) {
      const tgt = targets[i];
      const issued = tgt.harvest + rng.uniform(4, 40) * HOUR;
      const copiedId = await insert(certSql, [tgt.id, uid(['inspector', rng.randrange(9)]), src.cert.grade,
        ts(issued), ts(issued + 180 * DAY), src.cert.hash, `seed/certificates/${tgt.code}.pdf`]);
      reusePairs.push({
        cert_hash: src.cert.hash,
        batch_ids: [src.id, tgt.id],
        batch_codes: [src.code, tgt.code],
        certificate_ids: [src.cert.id, copiedId],
      });
    }

    // Sign every certificate exactly like the API does, so their QR codes verify
    console.log('Signing certificates...');
    const certs = (await client.query(`SELECT id, batch_id, cert_hash, ${ISSUED_US_SQL} AS issued_us FROM certificates`)).rows;
    for (const c of certs) {
      await client.query('UPDATE certificates SET signature = $1 WHERE id = $2',
        [sign(certificatePayload(c.id, c.batch_id, c.cert_hash, c.issued_us)), c.id]);
    }

    await client.query('COMMIT');

    // ---------------------------------------------------------- ground truth files
    const tagged = (tag) => specs.filter((s) => s.tags.has(tag));
    const truth = {
      CERT_REUSE: reusePairs,
      DOUBLE_DELIVERY: tagged('DOUBLE_DELIVERY').map((s) => ({ batch_id: s.id, batch_code: s.code })),
      IMPOSSIBLE_TRAVEL: tagged('IMPOSSIBLE_TRAVEL').map((s) => ({
        batch_id: s.id, batch_code: s.code, shipment_id: s.shipmentIds.at(-1), distance_km: s.legs.at(-1).distance,
      })),
      WEIGHT_ANOMALY: tagged('WEIGHT_ANOMALY').map((s) => ({ batch_id: s.id, batch_code: s.code })),
      INSPECTOR_BIAS: [{ inspector_id: uid(['inspector', BIASED_INSPECTOR]), email: `inspector${BIASED_INSPECTOR + 1}@${EMAIL_DOMAIN}` }],
      MASS_BALANCE: Object.entries(MASS_BALANCE_FARMS).map(([f, [crop]]) => ({
        farm_id: farmIds[f], farm: FARMS[f][0], crop_type: crop,
      })),
      OVERSOLD: tagged('OVERSOLD').map((s) => ({
        batch_id: s.id, batch_code: s.code, sold_kg: round2(s.saleRows.reduce((a, x) => a + x.kg, 0)),
      })),
    };
    await fs.writeFile(OUT_FILE, `${JSON.stringify(truth, null, 2)}\n`);

    const lines = ['# Demo users', '',
      `Generated by \`scripts/seed.js\`. Every account uses the password \`${DEMO_PASSWORD}\`.`,
      'These are demo-only accounts; never reuse this password anywhere real.', '',
      '| Email | Role | Name |', '|---|---|---|',
      ...demoRows.map(([e, r, n]) => `| ${e} | ${r} | ${n} |`),
      '', '## Sign-ups waiting for approval', '',
      'These two requested an account through the sign-up page. They cannot log in',
      '("waiting for admin approval") until the admin approves them on the Users page.', '',
      '| Email | Role |', '|---|---|',
      `| meena.patil@${EMAIL_DOMAIN} | FARMER |`, `| arif.traders@${EMAIL_DOMAIN} | BUYER |`];
    await fs.writeFile(DEMO_FILE, `${lines.join('\n')}\n`);

    console.log('\nDone.');
    console.log(`  users: ${demoRows.length}   batches: ${specs.length} (+ ${await count('batches') - specs.length} lots from sales)   sales: ${await count('sales')}   shipments: ${await count('shipments')}   `
      + `events: ${await count('batch_events')}   certificates: ${certs.length}   audit rows: ${await count('audit_logs')}`);
    console.log('  planted fraud written to scripts/planted_fraud.json');
    console.log(`  demo login: any user above with password '${DEMO_PASSWORD}', e.g. analyst1@${EMAIL_DOMAIN}`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`Seed failed: ${err.message}`);
  process.exitCode = 1;
});
