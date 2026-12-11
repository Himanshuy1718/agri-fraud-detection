// Trace and recall over the tree of lots, and the public lot page behind a lot's QR code.
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, loginAs, sql } from './helpers.js';

let who;
let market;

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
  who = {
    farmer: await loginAs('FARMER'), wholesaler: await loginAs('BUYER'), retailer: await loginAs('BUYER'),
    analyst: await loginAs('ANALYST'), inspector: await loginAs('INSPECTOR'), admin: await loginAs('ADMIN'),
  };
  market = (await api().post('/admin/locations').set(who.admin.auth)
    .send({ name: `Trace Mandi ${crypto.randomUUID().slice(0, 6)}`, type: 'MARKET', lat: 28.7, lon: 77.2 })).body;
});

const buy = (user, batchId, kg) =>
  api().post(`/batches/${batchId}/sales`).set(user.auth).send({ location_id: market.id, quantity_kg: kg });

/**
 * harvest (1000 kg, certified)
 *  |- lot1: 600 kg to the wholesaler
 *  |    `- lot1-1: 200 kg to the retailer
 *  `- lot2: 400 kg to the retailer
 */
async function tree() {
  const farm = (await api().post('/farms').set(who.farmer.auth).send({ name: 'Trace Farm', lat: 29.9, lon: 77.5, acreage_ha: 5 })).body;
  await api().put(`/farms/${farm.id}/crops`).set(who.farmer.auth).send({ crop_type: 'onion', area_ha: 2 });
  const harvest = (await api().post('/batches').set(who.farmer.auth)
    .send({ farm_id: farm.id, crop_type: 'onion', initial_weight_kg: 1020, harvest_date: new Date().toISOString().slice(0, 10) })).body;
  await sql.query(`UPDATE batch_events SET event_time = now() - interval '3 days' WHERE batch_id = $1`, [harvest.id]);
  await sql.query(`INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
                   VALUES ($1, 'DELIVERED', $2, 1000, now() - interval '2 days', $3)`, [harvest.id, market.id, who.farmer.id]);
  await sql.query(`UPDATE batches SET status = 'DELIVERED' WHERE id = $1`, [harvest.id]);
  const cert = (await api().post('/certificates/generate').set(who.inspector.auth).send({ batch_id: harvest.id, grade: 'A' })).body;
  const lot1 = (await buy(who.wholesaler, harvest.id, 600)).body.lot;
  const lot2 = (await buy(who.retailer, harvest.id, 400)).body.lot;
  const lot11 = (await buy(who.retailer, lot1.id, 200)).body.lot;
  return { harvest, cert, lot1, lot2, lot11 };
}

const lotSig = async (user, lotId) => {
  const res = await api().get(`/batches/${lotId}/qr`).set(user.auth);
  expect(res.headers['content-type']).toMatch(/image\/png/);
  return new URL(res.headers['x-verify-url']).searchParams.get('sig');
};

describe('trace', () => {
  it('walks up to the harvest and down to every lot, with who holds how much', async () => {
    const t = await tree();
    const res = await api().get(`/batches/${t.lot11.id}/trace`).set(who.analyst.auth); // asked from the smallest lot
    expect(res.body.root_batch_id).toBe(t.harvest.id);
    expect(res.body.nodes.map((n) => [n.batch_code, n.depth])).toEqual([
      [t.harvest.batch_code, 0], [t.lot1.batch_code, 1], [t.lot11.batch_code, 2], [t.lot2.batch_code, 1]]);
    const kg = Object.fromEntries(res.body.buyers.map((b) => [b.id, Number(b.total_kg)]));
    expect(kg).toEqual({ [who.wholesaler.id]: 600, [who.retailer.id]: 600 });
  });
});

describe('recall', () => {
  it('recalls a lot and everything made from it, but not the harvest or sibling lots', async () => {
    const t = await tree();
    const res = await api().post(`/batches/${t.lot1.id}/recall`).set(who.analyst.auth)
      .send({ reason: 'Pesticide residue above limit in lab sample 4471' });
    expect(res.status).toBe(201);
    expect(res.body.lots.map((l) => l.batch_code)).toEqual([t.lot1.batch_code, t.lot11.batch_code]);
    expect(res.body.buyers.map((b) => b.id).sort()).toEqual([who.wholesaler.id, who.retailer.id].sort());

    const grandchild = await api().get(`/verify/lot/${t.lot11.id}?sig=${await lotSig(who.retailer, t.lot11.id)}`);
    expect(grandchild.body.result).toBe('INVALID');
    expect(grandchild.body.reasons[0]).toMatch(/RECALLED .*Pesticide residue/);
    const sibling = await api().get(`/verify/lot/${t.lot2.id}?sig=${await lotSig(who.retailer, t.lot2.id)}`);
    expect(sibling.body.recall).toBeNull();
    const verifyUrl = new URL(t.cert.verify_url);
    const harvestCheck = await api().get(`/verify/${t.cert.id}?sig=${verifyUrl.searchParams.get('sig')}`);
    expect(harvestCheck.body.recall).toBeNull();
  });

  it('a recalled lot cannot be sold, and cannot be recalled twice', async () => {
    const t = await tree();
    await api().post(`/batches/${t.harvest.id}/recall`).set(who.analyst.auth).send({ reason: 'Salmonella found at the packhouse' });
    expect((await buy(who.retailer, t.lot1.id, 50)).status).toBe(409);
    const again = await api().post(`/batches/${t.lot1.id}/recall`).set(who.analyst.auth).send({ reason: 'Second recall of the same produce' });
    expect(again.status).toBe(409);
    const cert = await api().get(`/verify/${t.cert.id}?sig=${new URL(t.cert.verify_url).searchParams.get('sig')}`);
    expect(cert.body.result).toBe('INVALID'); // the certificate's batch itself is recalled
    const list = (await api().get('/recalls').set(who.analyst.auth)).body;
    expect(Number(list.find((r) => r.batch_id === t.harvest.id).lots_covered)).toBe(3);
  });

  it('needs a real reason, and only analysts and admins may recall', async () => {
    const t = await tree();
    expect((await api().post(`/batches/${t.lot1.id}/recall`).set(who.analyst.auth).send({ reason: 'bad' })).status).toBe(422);
    expect((await api().post(`/batches/${t.lot1.id}/recall`).set(who.wholesaler.auth).send({ reason: 'I want to recall this lot now' })).status).toBe(403);
    expect((await api().get(`/batches/${t.lot1.id}/trace`).set(who.farmer.auth)).status).toBe(403);
  });
});

describe('public lot page', () => {
  it('shows the chain back to the certified harvest, and refuses a forged QR code', async () => {
    const t = await tree();
    const sig = await lotSig(who.retailer, t.lot11.id);
    const res = await api().get(`/verify/lot/${t.lot11.id}?sig=${sig}`);
    expect(res.body.result).toBe('VALID');
    expect(res.body.certified).toBe(true);
    expect(res.body.chain.map((c) => c.batch_code)).toEqual([t.harvest.batch_code, t.lot1.batch_code, t.lot11.batch_code]);
    expect(Number(res.body.chain[2].bought_kg)).toBe(200);
    expect(res.body.chain[0]).not.toHaveProperty('id');
    const forged = await api().get(`/verify/lot/${t.lot11.id}?sig=${sig.slice(0, -1)}x`);
    expect(forged.body.result).toBe('INVALID');
  });

  it('warns when the harvest the lot came from was oversold', async () => {
    const t = await tree();
    await buy(who.wholesaler, t.harvest.id, 500); // 1,500 kg sold from 1,000 kg
    const res = await api().get(`/verify/lot/${t.lot2.id}?sig=${await lotSig(who.retailer, t.lot2.id)}`);
    expect(res.body.result).toBe('FLAGGED');
    expect(res.body.reasons.join(' ')).toMatch(/Batch oversold/);
  });
});
