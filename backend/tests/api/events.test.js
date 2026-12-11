// Warehouse and buyer events, reference data, and the accuracy calculation itself.
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate } from '../../src/services/fraudEvaluation.js';
import { api, loginAs, sql } from './helpers.js';

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
let who;
let warehouse; // a storage location

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
  who = { farmer: await loginAs('FARMER'), wh: await loginAs('WAREHOUSE'), buyer: await loginAs('BUYER'), admin: await loginAs('ADMIN') };
  warehouse = (await api().post('/admin/locations').set(who.admin.auth)
    .send({ name: `Event Test Store ${crypto.randomUUID().slice(0, 6)}`, type: 'WAREHOUSE', lat: 18.52, lon: 73.85 })).body;
});

async function batchCreatedDaysAgo(days = 2) {
  const farm = (await api().post('/farms').set(who.farmer.auth).send({ name: 'Event Farm', lat: 19.99, lon: 73.79, acreage_ha: 5 })).body;
  await api().put(`/farms/${farm.id}/crops`).set(who.farmer.auth).send({ crop_type: 'onion', area_ha: 2 });
  const b = (await api().post('/batches').set(who.farmer.auth)
    .send({ farm_id: farm.id, crop_type: 'onion', initial_weight_kg: 1000, harvest_date: new Date().toISOString().slice(0, 10) })).body;
  await sql.query(`UPDATE batch_events SET event_time = now() - make_interval(days => $2) WHERE batch_id = $1`, [b.id, days]);
  return b;
}

const record = (user, batchId, body) => api().post(`/batches/${batchId}/events`).set(user.auth).send({ location_id: warehouse.id, ...body });

describe('warehouse and buyer events', () => {
  it('warehouse stores a batch in and out; the batch status follows', async () => {
    const b = await batchCreatedDaysAgo();
    const into = await record(who.wh, b.id, { event_type: 'STORED_IN', weight_kg: 990, event_time: iso(30) });
    expect(into.status).toBe(201);
    expect((await api().get(`/batches/${b.id}`).set(who.wh.auth)).body.status).toBe('IN_STORAGE');
    expect((await record(who.wh, b.id, { event_type: 'STORED_OUT', weight_kg: 985, event_time: iso(5) })).status).toBe(201);
  });

  it('flags a weight drop in storage straight away', async () => {
    const b = await batchCreatedDaysAgo();
    const res = await record(who.wh, b.id, { event_type: 'STORED_IN', weight_kg: 800, event_time: iso(10) });
    expect(res.body.fraud_flags.map((f) => f.rule)).toContain('WEIGHT_ANOMALY');
  });

  it('a buyer records SOLD without a weight; selling twice is flagged', async () => {
    const b = await batchCreatedDaysAgo();
    expect((await record(who.buyer, b.id, { event_type: 'SOLD', event_time: iso(3) })).status).toBe(201);
    const again = await record(who.buyer, b.id, { event_type: 'SOLD', event_time: iso(1) });
    expect(again.body.fraud_flags.map((f) => f.rule)).toContain('DOUBLE_DELIVERY');
  });

  it('refuses the wrong role, a missing weight, a future time and an unknown batch', async () => {
    const b = await batchCreatedDaysAgo();
    expect((await record(who.buyer, b.id, { event_type: 'STORED_IN', weight_kg: 990 })).status).toBe(403);
    expect((await record(who.wh, b.id, { event_type: 'STORED_IN' })).status).toBe(422);
    expect((await record(who.wh, b.id, { event_type: 'STORED_IN', weight_kg: 990, event_time: iso(-48) })).status).toBe(422);
    expect((await record(who.wh, 999999, { event_type: 'STORED_IN', weight_kg: 990 })).status).toBe(404);
  });
});

describe('reference data', () => {
  it('lists locations (filtered by type) and crops for logged-in users', async () => {
    const stores = await api().get('/locations?type=WAREHOUSE').set(who.wh.auth);
    expect(stores.body.every((l) => l.type === 'WAREHOUSE')).toBe(true);
    expect(stores.body.some((l) => l.id === warehouse.id)).toBe(true);
    expect((await api().get('/crops').set(who.farmer.auth)).body.some((c) => c.crop_type === 'onion')).toBe(true);
  });

  it('publishes the certificate signing key without login', async () => {
    const res = await api().get('/signing-key');
    expect(res.body.algorithm).toBe('Ed25519');
    expect(res.body.public_key_pem).toMatch(/BEGIN PUBLIC KEY/);
  });
});

describe('accuracy calculation (precision and recall)', () => {
  it('counts caught, missed and false alarms per rule', async () => {
    const planted = {
      CERT_REUSE: [{ cert_hash: 'h1', batch_ids: [1, 2] }, { cert_hash: 'h2', batch_ids: [3, 4] }],
      IMPOSSIBLE_TRAVEL: [{ shipment_id: 10, batch_id: 5 }],
    };
    const flags = [
      { id: 1, rule_code: 'CERT_REUSE', evidence: { cert_hash: 'h1' } }, // caught
      { id: 2, rule_code: 'CERT_REUSE', evidence: { cert_hash: 'h9' } }, // false alarm
      { id: 3, rule_code: 'IMPOSSIBLE_TRAVEL', evidence: { shipment_ids: [10] } }, // caught
      { id: 4, rule_code: 'ML_ANOMALY', evidence: { batch_ids: [5] } }, // on a fraud batch
    ];
    const report = await evaluate({ all: async () => flags }, planted);
    const reuse = report.rules.find((r) => r.rule === 'CERT_REUSE');
    expect(reuse).toMatchObject({ true_positives: 1, false_negatives: 1, false_positives: 1, precision: 0.5, recall: 0.5 });
    expect(report.overall).toMatchObject({ tp: 2, fn: 1, fp: 1 });
    expect(report.statistical_anomaly).toMatchObject({ flags: 1, on_batches_with_planted_fraud: 1 });
  });
});
