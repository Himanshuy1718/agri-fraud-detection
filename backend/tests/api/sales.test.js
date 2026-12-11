// Partial sales: buyers take part of a batch, each portion becomes a lot of its own,
// and selling more than the batch weighed is flagged (OVERSOLD).
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, loginAs, sql } from './helpers.js';

let who;
let market;

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
  who = {
    farmer: await loginAs('FARMER'), buyerA: await loginAs('BUYER'), buyerB: await loginAs('BUYER'),
    analyst: await loginAs('ANALYST'), admin: await loginAs('ADMIN'),
  };
  market = (await api().post('/admin/locations').set(who.admin.auth)
    .send({ name: `Sales Test Mandi ${crypto.randomUUID().slice(0, 6)}`, type: 'MARKET', lat: 19.07, lon: 72.99 })).body;
});

/** A batch that arrived at the market weighing `kg` (shipments are tested elsewhere). */
async function deliveredBatch(kg = 1000) {
  const farm = (await api().post('/farms').set(who.farmer.auth).send({ name: 'Sales Farm', lat: 19.99, lon: 73.79, acreage_ha: 5 })).body;
  await api().put(`/farms/${farm.id}/crops`).set(who.farmer.auth).send({ crop_type: 'onion', area_ha: 2 });
  const b = (await api().post('/batches').set(who.farmer.auth)
    .send({ farm_id: farm.id, crop_type: 'onion', initial_weight_kg: kg + 20, harvest_date: new Date().toISOString().slice(0, 10) })).body;
  await sql.query(`UPDATE batch_events SET event_time = now() - interval '2 days' WHERE batch_id = $1`, [b.id]);
  await sql.query(`INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
                   VALUES ($1, 'DELIVERED', $2, $3, now() - interval '1 day', $4)`, [b.id, market.id, kg, who.farmer.id]);
  await sql.query(`UPDATE batches SET status = 'DELIVERED' WHERE id = $1`, [b.id]);
  return b;
}

const buy = (user, batchId, body = {}) =>
  api().post(`/batches/${batchId}/sales`).set(user.auth).send({ location_id: market.id, ...body });

describe('partial sales', () => {
  it('two buyers share a batch: each gets a lot, the remainder shrinks, then the batch is SOLD', async () => {
    const b = await deliveredBatch(1000);
    const first = await buy(who.buyerA, b.id, { quantity_kg: 600 });
    expect(first.status).toBe(201);
    expect(first.body.lot.batch_code).toBe(`${b.batch_code}-1`);
    expect(Number(first.body.stock.remaining_kg)).toBe(400);
    expect((await api().get(`/batches/${b.id}`).set(who.analyst.auth)).body.status).toBe('DELIVERED'); // partly sold

    const rest = await buy(who.buyerB, b.id); // no quantity: takes what is left
    expect(Number(rest.body.sale.quantity_kg)).toBe(400);
    expect(rest.body.fraud_flags).toHaveLength(0);
    const detail = (await api().get(`/batches/${b.id}`).set(who.analyst.auth)).body;
    expect(detail.status).toBe('SOLD');
    expect(detail.lots.map((l) => l.batch_code)).toEqual([`${b.batch_code}-1`, `${b.batch_code}-2`]);
    expect(detail.sales).toHaveLength(2);
  });

  it('a lot can be sold on: wholesaler to retailer', async () => {
    const b = await deliveredBatch(1000);
    const lot = (await buy(who.buyerA, b.id, { quantity_kg: 600 })).body.lot;
    const resale = await buy(who.buyerB, lot.id, { quantity_kg: 250 });
    expect(resale.status).toBe(201);
    expect(resale.body.lot.batch_code).toBe(`${lot.batch_code}-1`);
    const lotDetail = (await api().get(`/batches/${lot.id}`).set(who.analyst.auth)).body;
    expect(lotDetail.parent.batch_code).toBe(b.batch_code);
    expect(Number(lotDetail.remaining_kg)).toBe(350);
  });

  it('records but flags selling more than the batch weighed (OVERSOLD)', async () => {
    const b = await deliveredBatch(1000);
    await buy(who.buyerA, b.id, { quantity_kg: 1000 });
    const extra = await buy(who.buyerB, b.id, { quantity_kg: 800 });
    expect(extra.status).toBe(201); // the sale is kept as evidence, not refused
    const [flag] = extra.body.fraud_flags;
    expect(flag).toMatchObject({ rule: 'OVERSOLD', severity: 'HIGH' });
    expect(flag.summary).toMatch(/1800 kg were sold/);
  });

  it('weighing a lot smaller than its parent is not a weight anomaly', async () => {
    const b = await deliveredBatch(1000);
    const res = await buy(who.buyerA, b.id, { quantity_kg: 100 });
    expect(res.body.fraud_flags).toHaveLength(0);
    const flags = (await api().get(`/fraud/flags?batch_id=${b.id}`).set(who.analyst.auth)).body.items;
    expect(flags.filter((f) => f.rule_code === 'WEIGHT_ANOMALY')).toHaveLength(0);
  });

  it('refuses batches not yet at a market, and only buyers may buy', async () => {
    const farm = (await api().post('/farms').set(who.farmer.auth).send({ name: 'Early Farm', lat: 19.9, lon: 73.7, acreage_ha: 2 })).body;
    await api().put(`/farms/${farm.id}/crops`).set(who.farmer.auth).send({ crop_type: 'onion', area_ha: 1 });
    const fresh = (await api().post('/batches').set(who.farmer.auth)
      .send({ farm_id: farm.id, crop_type: 'onion', initial_weight_kg: 500, harvest_date: new Date().toISOString().slice(0, 10) })).body;
    expect((await buy(who.buyerA, fresh.id, { quantity_kg: 100 })).status).toBe(422);
    const b = await deliveredBatch(1000);
    expect((await buy(who.farmer, b.id, { quantity_kg: 100 })).status).toBe(403);
    expect((await buy(who.buyerA, 999999, { quantity_kg: 100 })).status).toBe(404);
  });

  it('buyers see their own purchases, but not what other buyers bought', async () => {
    const b = await deliveredBatch(1000);
    await buy(who.buyerA, b.id, { quantity_kg: 300 });
    await buy(who.buyerB, b.id, { quantity_kg: 200 });
    const mine = (await api().get('/sales/mine').set(who.buyerA.auth)).body;
    expect(mine.some((s) => s.batch_code === b.batch_code && Number(s.quantity_kg) === 300)).toBe(true);
    const seenByA = (await api().get(`/batches/${b.id}`).set(who.buyerA.auth)).body;
    expect(seenByA.sales.map((s) => Number(s.quantity_kg))).toEqual([300]); // row-level security
    expect(Number(seenByA.remaining_kg)).toBe(500); // but the true remainder counts everyone
  });

  it('batch lists hide lots unless asked for', async () => {
    const b = await deliveredBatch(1000);
    await buy(who.buyerA, b.id, { quantity_kg: 300 });
    const top = (await api().get(`/batches?q=${b.batch_code}`).set(who.analyst.auth)).body.items;
    expect(top.map((x) => x.batch_code)).toEqual([b.batch_code]);
    const all = (await api().get(`/batches?q=${b.batch_code}&include_lots=true`).set(who.analyst.auth)).body.items;
    expect(all.map((x) => x.batch_code).sort()).toEqual([b.batch_code, `${b.batch_code}-1`]);
  });
});
