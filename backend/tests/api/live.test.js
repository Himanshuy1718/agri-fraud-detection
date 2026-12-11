// Live alerts: database triggers create notifications and pg_notify messages; the API
// streams them to the right users (Server-Sent Events).
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeLive } from '../../src/lib/live.js';
import { api, app, loginAs, sql } from './helpers.js';

let who;
let market;
let server;
let base;

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
  who = {
    farmer: await loginAs('FARMER'), wholesaler: await loginAs('BUYER'), retailer: await loginAs('BUYER'),
    analyst: await loginAs('ANALYST'), admin: await loginAs('ADMIN'),
  };
  market = (await api().post('/admin/locations').set(who.admin.auth)
    .send({ name: `Live Mandi ${crypto.randomUUID().slice(0, 6)}`, type: 'MARKET', lat: 12.97, lon: 77.59 })).body;
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await closeLive();
  await new Promise((resolve) => server.close(resolve));
});

const buy = (user, batchId, kg) =>
  api().post(`/batches/${batchId}/sales`).set(user.auth).send({ location_id: market.id, quantity_kg: kg });

/** Harvest of 1,000 kg at the market; the wholesaler buys 600 kg, the retailer 200 kg of that. */
async function soldBatch() {
  const farm = (await api().post('/farms').set(who.farmer.auth).send({ name: 'Live Farm', lat: 13.1, lon: 77.6, acreage_ha: 5 })).body;
  await api().put(`/farms/${farm.id}/crops`).set(who.farmer.auth).send({ crop_type: 'onion', area_ha: 2 });
  const b = (await api().post('/batches').set(who.farmer.auth)
    .send({ farm_id: farm.id, crop_type: 'onion', initial_weight_kg: 1020, harvest_date: new Date().toISOString().slice(0, 10) })).body;
  await sql.query(`UPDATE batch_events SET event_time = now() - interval '3 days' WHERE batch_id = $1`, [b.id]);
  await sql.query(`INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
                   VALUES ($1, 'DELIVERED', $2, 1000, now() - interval '2 days', $3)`, [b.id, market.id, who.farmer.id]);
  await sql.query(`UPDATE batches SET status = 'DELIVERED' WHERE id = $1`, [b.id]);
  const lot = (await buy(who.wholesaler, b.id, 600)).body.lot;
  const small = (await buy(who.retailer, lot.id, 200)).body.lot;
  return { b, lot, small };
}

/** Open the live stream and collect events until `stop()` is called. */
async function listen(user) {
  const controller = new AbortController();
  const res = await fetch(`${base}/live`, { headers: user.auth, signal: controller.signal });
  const reader = res.body.getReader();
  const events = [];
  let buffer = '';
  let ready;
  const isReady = new Promise((resolve) => { ready = resolve; });
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += new TextDecoder().decode(value);
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const type = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (type === 'ready') ready();
          else if (type) events.push({ type, ...JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  await isReady;
  const waitFor = async (match, ms = 3000) => {
    for (const until = Date.now() + ms; Date.now() < until;) {
      const hit = events.find(match);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };
  return { events, waitFor, stop: () => controller.abort() };
}

describe('notifications from database triggers', () => {
  it('a recall notifies every buyer holding a lot made from the batch, naming their lots', async () => {
    const t = await soldBatch();
    await api().post(`/batches/${t.b.id}/recall`).set(who.analyst.auth).send({ reason: 'Aflatoxin above the legal limit' });
    const inbox = (await api().get('/notifications').set(who.retailer.auth)).body;
    const n = inbox.items.find((x) => x.batch_id === t.b.id);
    expect(n.kind).toBe('RECALL');
    expect(n.body).toMatch(/Aflatoxin/);
    expect(n.body).toContain(t.small.batch_code);
    expect(n.body).not.toContain(`${t.lot.batch_code},`); // the wholesaler's lot is not the retailer's
  });

  it('revoking the certificate notifies the buyers; marking read works only on your own', async () => {
    const t = await soldBatch();
    const inspector = await loginAs('INSPECTOR');
    const cert = (await api().post('/certificates/generate').set(inspector.auth).send({ batch_id: t.b.id, grade: 'A' })).body;
    await sql.query(`UPDATE certificates SET status = 'REVOKED' WHERE id = $1`, [cert.id]);
    const inbox = (await api().get('/notifications').set(who.wholesaler.auth)).body;
    const n = inbox.items.find((x) => x.kind === 'CERT_REVOKED' && x.batch_id === t.b.id);
    expect(n.body).toContain(t.lot.batch_code);
    expect((await api().post(`/notifications/${n.id}/read`).set(who.retailer.auth)).status).toBe(404);
    expect((await api().post(`/notifications/${n.id}/read`).set(who.wholesaler.auth)).status).toBe(204);
    await api().post('/notifications/read-all').set(who.wholesaler.auth);
    expect((await api().get('/notifications').set(who.wholesaler.auth)).body.unread).toBe(0);
  });
});

describe('live stream', () => {
  it('pushes a recall to the buyer and a HIGH flag to the analyst, each only to them', async () => {
    const t = await soldBatch();
    const buyerStream = await listen(who.retailer);
    const analystStream = await listen(who.analyst);

    await api().post(`/batches/${t.small.id}/recall`).set(who.analyst.auth).send({ reason: 'Glass fragments found in sacks' });
    const pushed = await buyerStream.waitFor((e) => e.type === 'notification' && e.batch_id === t.small.id);
    expect(pushed?.kind).toBe('RECALL');

    await buy(who.wholesaler, t.b.id, 700); // 1,300 kg sold from 1,000 kg -> OVERSOLD (HIGH)
    const flag = await analystStream.waitFor((e) => e.type === 'flag' && e.rule_code === 'OVERSOLD');
    expect(flag?.severity).toBe('HIGH');

    expect(buyerStream.events.some((e) => e.type === 'flag')).toBe(false);
    expect(analystStream.events.some((e) => e.type === 'notification')).toBe(false);
    buyerStream.stop();
    analystStream.stop();
  });

  it('needs a login', async () => {
    expect((await api().get('/live')).status).toBe(401);
  });
});
