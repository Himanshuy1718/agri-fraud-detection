// Fraud engine: real-time flags, no duplicates, analyst decisions respected, flags API, daily scan.
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { runRules } from '../../src/services/fraudEngine.js';
import { api, loginAs, sql } from './helpers.js';

const HOUR = 3600 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const randomPdf = () => Buffer.concat([Buffer.from('%PDF-1.4 fraud-test '), crypto.randomBytes(16)]);
const rulesIn = (res) => res.body.fraud_flags.map((f) => f.rule);

beforeAll(async () => {
  // onion: max 35,000 kg per hectare, may lose 6% / gain 1% between weighings
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
});

async function makeFarm(farmer, areaHa = 5) {
  const farm = await api().post('/farms').set(farmer.auth).send({ name: 'Fraud Test Farm', lat: 19.9975, lon: 73.7898, acreage_ha: 10 });
  await api().put(`/farms/${farm.body.id}/crops`).set(farmer.auth).send({ crop_type: 'onion', area_ha: areaHa });
  return farm.body;
}

async function makeBatch(farmer, { farm, weight = 1000 } = {}) {
  const f = farm ?? await makeFarm(farmer);
  return api().post('/batches').set(farmer.auth)
    .send({ farm_id: f.id, crop_type: 'onion', initial_weight_kg: weight, harvest_date: new Date().toISOString().slice(0, 10) });
}

const issue = (inspector, batchId, pdf) => api().post('/certificates').set(inspector.auth)
  .field('batch_id', String(batchId)).field('grade', 'B')
  .attach('file', pdf, { filename: 'cert.pdf', contentType: 'application/pdf' });

async function shipToMarket(transporter, batchId, { weight, hoursAgo }) {
  await sql.query(`UPDATE batch_events SET event_time = now() - interval '1 day' WHERE batch_id = $1`, [batchId]);
  const admin = await loginAs('ADMIN');
  const market = await api().post('/admin/locations').set(admin.auth)
    .send({ name: `Fraud Test Market ${crypto.randomUUID().slice(0, 6)}`, type: 'MARKET', lat: 19.0771, lon: 72.9986 });
  const ship = await api().post('/shipments').set(transporter.auth)
    .send({ batch_id: batchId, to_location_id: market.body.id, weight_kg: 1000, shipped_at: iso(hoursAgo * HOUR) });
  expect(ship.status).toBe(201);
  return api().post(`/shipments/${ship.body.id}/deliver`).set(transporter.auth).send({ weight_kg: weight, delivered_at: iso(0) });
}

describe('real-time detection', () => {
  it('raises one HIGH CERT_REUSE flag when a certificate file is reused, without duplicates', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const b1 = (await makeBatch(farmer)).body;
    const b2 = (await makeBatch(farmer)).body;
    const pdf = randomPdf();

    const first = await issue(inspector, b1.id, pdf);
    expect(rulesIn(first)).not.toContain('CERT_REUSE');
    const reused = await issue(inspector, b2.id, pdf);
    const flag = reused.body.fraud_flags.find((f) => f.rule === 'CERT_REUSE');
    expect(flag).toMatchObject({ severity: 'HIGH', outcome: 'CREATED' });
    expect(flag.score).toBeGreaterThanOrEqual(80);

    // Running the rule again finds the same problem but does not create a second flag
    const again = await runRules(sql, { codes: ['CERT_REUSE'], source: 'DAILY_SCAN', batchId: b1.id });
    expect(again).toEqual([expect.objectContaining({ flag_id: flag.flag_id, outcome: 'UNCHANGED' })]);
  });

  it('flags a delivery too fast for the distance, and too much weight lost on the way', async () => {
    const [farmer, transporter] = [await loginAs('FARMER'), await loginAs('TRANSPORTER')];
    const batch = (await makeBatch(farmer)).body;
    // Nashik -> Mumbai is about 170 km by road: 1 hour means about 170 km/h; 1000 -> 700 kg is -30%
    const res = await shipToMarket(transporter, batch.id, { weight: 700, hoursAgo: 1 });
    expect(res.status).toBe(200);
    expect(rulesIn(res)).toEqual(expect.arrayContaining(['IMPOSSIBLE_TRAVEL', 'WEIGHT_ANOMALY']));
    const travel = res.body.fraud_flags.find((f) => f.rule === 'IMPOSSIBLE_TRAVEL');
    expect(travel.summary).toMatch(/km\/h/);
  });

  it('does not flag a normal trip', async () => {
    const [farmer, transporter] = [await loginAs('FARMER'), await loginAs('TRANSPORTER')];
    const batch = (await makeBatch(farmer)).body;
    const res = await shipToMarket(transporter, batch.id, { weight: 985, hoursAgo: 5 });
    expect(rulesIn(res)).not.toContain('IMPOSSIBLE_TRAVEL');
    expect(rulesIn(res)).not.toContain('WEIGHT_ANOMALY');
  });

  it('flags a farm that produced more than its land can grow (mass balance)', async () => {
    const farmer = await loginAs('FARMER');
    const farm = await makeFarm(farmer, 1); // 1 ha of onion: at most 35,000 kg a year
    const ok = await makeBatch(farmer, { farm, weight: 30000 });
    expect(rulesIn(ok)).not.toContain('MASS_BALANCE');
    const tooMuch = await makeBatch(farmer, { farm, weight: 20000 }); // 50,000 kg in total
    const flag = tooMuch.body.fraud_flags.find((f) => f.rule === 'MASS_BALANCE');
    expect(flag).toMatchObject({ severity: 'HIGH' });
    expect(flag.summary).toMatch(/1\.43x the maximum/);
  });
});

describe('analyst decisions', () => {
  it('does not re-raise a dismissed flag, but does when new evidence appears', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const batches = [];
    for (let i = 0; i < 3; i++) batches.push((await makeBatch(farmer)).body);
    const pdf = randomPdf();
    await issue(inspector, batches[0].id, pdf);
    const reused = await issue(inspector, batches[1].id, pdf);
    const flagId = reused.body.fraud_flags.find((f) => f.rule === 'CERT_REUSE').flag_id;

    // The analyst decides it was not fraud
    await sql.query(`UPDATE fraud_flags SET status = 'DISMISSED' WHERE id = $1`, [flagId]);
    const rerun = await runRules(sql, { codes: ['CERT_REUSE'], source: 'DAILY_SCAN', batchId: batches[0].id });
    expect(rerun[0].outcome).toBe('ALREADY_DECIDED');

    // The same file now appears on a THIRD batch: that is new evidence, so a new flag
    const third = await issue(inspector, batches[2].id, pdf);
    const newFlag = third.body.fraud_flags.find((f) => f.rule === 'CERT_REUSE');
    expect(newFlag.outcome).toBe('CREATED');
    expect(newFlag.flag_id).not.toBe(flagId);
  });
});

describe('flags API', () => {
  it('lets analysts list, filter and open flags; others get 403', async () => {
    const [farmer, inspector, analyst] = [await loginAs('FARMER'), await loginAs('INSPECTOR'), await loginAs('ANALYST')];
    const b1 = (await makeBatch(farmer)).body;
    const b2 = (await makeBatch(farmer)).body;
    const pdf = randomPdf();
    await issue(inspector, b1.id, pdf);
    await issue(inspector, b2.id, pdf);

    const list = await api().get('/fraud/flags').query({ rule: 'CERT_REUSE', batch_id: b2.id }).set(analyst.auth);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    const flag = list.body.items[0];
    expect(flag.summary).toContain(b1.batch_code);

    const detail = await api().get(`/fraud/flags/${flag.id}`).set(analyst.auth);
    expect(detail.body.batches.map((b) => b.id).sort()).toEqual([b1.id, b2.id].sort());

    expect((await api().get('/fraud/flags').set(farmer.auth)).status).toBe(403);
    expect((await api().get('/fraud/stats').set(analyst.auth)).body.open_by_severity.length).toBeGreaterThan(0);
  });

  it('lets only admins tune rules, and a disabled rule raises nothing', async () => {
    const [farmer, inspector, analyst, admin] = [
      await loginAs('FARMER'), await loginAs('INSPECTOR'), await loginAs('ANALYST'), await loginAs('ADMIN')];
    expect((await api().patch('/fraud/rules/CERT_REUSE').set(analyst.auth).send({ enabled: false })).status).toBe(403);

    const off = await api().patch('/fraud/rules/CERT_REUSE').set(admin.auth).send({ enabled: false });
    expect(off.body.enabled).toBe(false);
    try {
      const b1 = (await makeBatch(farmer)).body;
      const b2 = (await makeBatch(farmer)).body;
      const pdf = randomPdf();
      await issue(inspector, b1.id, pdf);
      const reused = await issue(inspector, b2.id, pdf);
      expect(reused.body.reuse_detected).toBe(true); // still reported to the inspector
      expect(rulesIn(reused)).not.toContain('CERT_REUSE'); // but no flag while the rule is off
    } finally {
      await api().patch('/fraud/rules/CERT_REUSE').set(admin.auth).send({ enabled: true });
    }
  });

  it('runs the daily scan on demand and records it in the audit log', async () => {
    const analyst = await loginAs('ANALYST');
    const res = await api().post('/fraud/scan').set(analyst.auth);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('by_rule');
    const logged = await sql.value(`SELECT count(*) FROM audit_logs WHERE action = 'FRAUD_SCAN' AND actor_id = $1`, [analyst.id]);
    expect(logged).toBe(1);
  });
});
