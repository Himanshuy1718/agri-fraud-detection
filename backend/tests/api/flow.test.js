// End-to-end flows: farm -> batch -> certificate -> public verification, and shipments.
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, loginAs, sql } from './helpers.js';

const HOUR = 3600 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const randomPdf = (label) => Buffer.concat([Buffer.from(`%PDF-1.4 ${label} `), crypto.randomBytes(16)]);

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
});

async function makeBatch(farmer, weight = 1000) {
  const farm = await api().post('/farms').set(farmer.auth).send({ name: 'Test Farm', lat: 19.9975, lon: 73.7898, acreage_ha: 10 });
  expect(farm.status).toBe(201);
  const crop = await api().put(`/farms/${farm.body.id}/crops`).set(farmer.auth).send({ crop_type: 'onion', area_ha: 5 });
  expect(crop.status).toBe(200);
  const batch = await api().post('/batches').set(farmer.auth)
    .send({ farm_id: farm.body.id, crop_type: 'onion', initial_weight_kg: weight, harvest_date: new Date().toISOString().slice(0, 10) });
  expect(batch.status).toBe(201);
  return batch.body;
}

const issue = (inspector, batchId, pdf) => api().post('/certificates').set(inspector.auth)
  .field('batch_id', String(batchId)).field('grade', 'A')
  .attach('file', pdf, { filename: 'cert.pdf', contentType: 'application/pdf' });

const sigOf = (cert) => new URL(cert.verify_url).searchParams.get('sig');

/** Pretend the batch was created yesterday, so a trip can start hours ago. */
const backdateCreation = (batchId) =>
  sql.query(`UPDATE batch_events SET event_time = now() - interval '1 day' WHERE batch_id = $1`, [batchId]);

async function makeMarket(name = 'Test Market Mumbai') {
  const admin = await loginAs('ADMIN');
  const res = await api().post('/admin/locations').set(admin.auth).send({ name, type: 'MARKET', lat: 19.0771, lon: 72.9986 });
  expect(res.status).toBe(201);
  return res.body;
}

describe('batches', () => {
  it('records a CREATED event when a batch is created', async () => {
    const batch = await makeBatch(await loginAs('FARMER'), 1234);
    expect(batch.batch_code).toMatch(/^AGR-\d{4}-\d+$/);
    expect(batch.timeline.map((e) => e.event_type)).toEqual(['CREATED']);
    expect(batch.timeline[0].weight_kg).toBe(1234);
  });

  it("hides another farmer's batch (row-level security)", async () => {
    const f1 = await loginAs('FARMER');
    const f2 = await loginAs('FARMER');
    const batch = await makeBatch(f1);
    expect((await api().get(`/batches/${batch.id}`).set(f2.auth)).status).toBe(404);
    const list = await api().get('/batches').set(f2.auth);
    expect(list.body.items.some((b) => b.id === batch.id)).toBe(false);
  });

  it('refuses events backdated before the batch history', async () => {
    const [farmer, warehouse, admin] = [await loginAs('FARMER'), await loginAs('WAREHOUSE'), await loginAs('ADMIN')];
    const batch = await makeBatch(farmer); // CREATED = now
    const store = await api().post('/admin/locations').set(admin.auth)
      .send({ name: 'Test Cold Store', type: 'WAREHOUSE', lat: 19.9, lon: 73.8 });
    const res = await api().post(`/batches/${batch.id}/events`).set(warehouse.auth)
      .send({ event_type: 'STORED_IN', location_id: store.body.id, weight_kg: 990, event_time: iso(3 * 24 * HOUR) });
    expect(res.status).toBe(422);
  });
});

describe('certificates and public verification', () => {
  it('issues a signed certificate that verifies as VALID', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const batch = await makeBatch(farmer);
    const pdf = randomPdf('organic certificate');

    const res = await issue(inspector, batch.id, pdf);
    expect(res.status).toBe(201);
    const cert = res.body;
    expect(cert.reuse_detected).toBe(false);
    expect(cert).not.toHaveProperty('signature'); // internals are not exposed

    // Public, no login: genuine QR -> VALID, with the batch journey
    const ok = await api().get(`/verify/${cert.id}`).query({ sig: sigOf(cert) });
    expect(ok.body.result).toBe('VALID');
    expect(ok.body.batch.batch_code).toBe(batch.batch_code);
    expect(ok.body.timeline[0]).not.toHaveProperty('recorded_by'); // privacy on the public page

    // Forged / guessed QR -> INVALID
    const bad = await api().get(`/verify/${cert.id}`).query({ sig: 'x'.repeat(22) });
    expect(bad.body.result).toBe('INVALID');

    // Buyer uploads the same PDF -> match; an edited PDF -> INVALID
    const same = await api().post(`/verify/${cert.id}/file`).query({ sig: sigOf(cert) })
      .attach('file', pdf, { filename: 'c.pdf', contentType: 'application/pdf' });
    expect(same.body.checks.file_hash_matches).toBe(true);
    expect(same.body.result).toBe('VALID');
    const edited = await api().post(`/verify/${cert.id}/file`).query({ sig: sigOf(cert) })
      .attach('file', Buffer.concat([pdf, Buffer.from(' edited')]), { filename: 'c.pdf', contentType: 'application/pdf' });
    expect(edited.body.result).toBe('INVALID');

    // The QR code endpoint returns a PNG image
    const qr = await api().get(`/certificates/${cert.id}/qr`).set(inspector.auth);
    expect(qr.status).toBe(200);
    expect(qr.headers['content-type']).toBe('image/png');
  });

  it('records a reused certificate and shows FLAGGED on verify', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const b1 = await makeBatch(farmer);
    const b2 = await makeBatch(farmer);
    const pdf = randomPdf('reused certificate');

    const first = (await issue(inspector, b1.id, pdf)).body;
    const second = await issue(inspector, b2.id, pdf);
    expect(second.status).toBe(201); // stored as evidence, not rejected
    expect(second.body.reuse_detected).toBe(true);

    const check = await api().get(`/verify/${first.id}`).query({ sig: sigOf(first) });
    expect(check.body.result).toBe('FLAGGED');
    expect(check.body.reasons.join(' ')).toContain(b2.batch_code);
  });

  it('detects a certificate row edited directly in the database', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const cert = (await issue(inspector, (await makeBatch(farmer)).id, randomPdf('x'))).body;
    // Someone with database access swaps the stored hash
    await sql.query('UPDATE certificates SET cert_hash = $1 WHERE id = $2', ['0'.repeat(64), cert.id]);
    const res = await api().get(`/verify/${cert.id}`).query({ sig: sigOf(cert) });
    expect(res.body.result).toBe('INVALID');
    expect(res.body.checks.signature_valid).toBe(false);
  });

  it('rejects a file that is not a PDF', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const res = await issue(inspector, (await makeBatch(farmer)).id, Buffer.from('MZ this is an exe'));
    expect(res.status).toBe(422);
  });

  it('generates a certificate PDF whose QR verifies, and catches it when reused on another batch', async () => {
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const b1 = await makeBatch(farmer, 2500);
    const b2 = await makeBatch(farmer);

    const gen = await api().post('/certificates/generate').set(inspector.auth).send({ batch_id: b1.id, grade: 'A' });
    expect(gen.status).toBe(201);
    expect(gen.body.certificate_number).toMatch(/^AGT-CERT-\d{4}-\d{6}$/);
    expect(gen.body.reuse_detected).toBe(false);

    // Download the PDF: it is a real PDF and its fingerprint is the one stored in the database
    const file = await api().get(gen.body.file_url).set(inspector.auth).buffer(true)
      .parse((res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(crypto.createHash('sha256').update(file.body).digest('hex')).toBe(gen.body.cert_hash);

    // The QR printed on it verifies as VALID, and the buyer's copy of the file matches
    const ok = await api().post(`/verify/${gen.body.id}/file`).query({ sig: sigOf(gen.body) })
      .attach('file', file.body, { filename: 'cert.pdf', contentType: 'application/pdf' });
    expect(ok.body.result).toBe('VALID');
    expect(ok.body.checks.file_hash_matches).toBe(true);

    // Fraud: the same downloaded PDF is uploaded for a different batch
    const reused = await issue(inspector, b2.id, file.body);
    expect(reused.status).toBe(201);
    expect(reused.body.reuse_detected).toBe(true);
    expect(reused.body.reused_from[0].batch_code).toBe(b1.batch_code);
    const flagged = await api().get(`/verify/${gen.body.id}`).query({ sig: sigOf(gen.body) });
    expect(flagged.body.result).toBe('FLAGGED');
  });

  it('only lets inspectors generate certificates', async () => {
    const farmer = await loginAs('FARMER');
    const batch = await makeBatch(farmer);
    const res = await api().post('/certificates/generate').set(farmer.auth).send({ batch_id: batch.id, grade: 'A' });
    expect(res.status).toBe(403);
  });

  it('returns 404 for an unknown certificate', async () => {
    expect((await api().get('/verify/999999999').query({ sig: 'x' })).status).toBe(404);
  });

  it('logs every verification', async () => {
    const before = await sql.value('SELECT count(*) FROM verifications');
    const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
    const cert = (await issue(inspector, (await makeBatch(farmer)).id, randomPdf('log'))).body;
    await api().get(`/verify/${cert.id}`).query({ sig: sigOf(cert) });
    expect(await sql.value('SELECT count(*) FROM verifications')).toBe(before + 1);
  });
});

describe('shipments', () => {
  it('ships and delivers, and blocks double delivery', async () => {
    const [farmer, transporter] = [await loginAs('FARMER'), await loginAs('TRANSPORTER')];
    const batch = await makeBatch(farmer);
    await backdateCreation(batch.id);
    const market = await makeMarket();

    const ship = await api().post('/shipments').set(transporter.auth)
      .send({ batch_id: batch.id, to_location_id: market.id, weight_kg: 995, shipped_at: iso(5 * HOUR) });
    expect(ship.status).toBe(201);
    expect(ship.body.distance_km).toBeGreaterThan(100); // Nashik -> Mumbai by road

    // Cannot start a second shipment while one is open
    const again = await api().post('/shipments').set(transporter.auth)
      .send({ batch_id: batch.id, to_location_id: market.id, weight_kg: 995 });
    expect(again.status).toBe(409);

    const done = await api().post(`/shipments/${ship.body.id}/deliver`).set(transporter.auth)
      .send({ weight_kg: 990, delivered_at: iso(0) });
    expect(done.status).toBe(200);
    expect(done.body.avg_speed_kmph).toBeLessThan(80);

    const twice = await api().post(`/shipments/${ship.body.id}/deliver`).set(transporter.auth).send({ weight_kg: 990 });
    expect(twice.status).toBe(409);

    const detail = await api().get(`/batches/${batch.id}`).set(farmer.auth);
    expect(detail.body.status).toBe('DELIVERED');
    expect(detail.body.timeline.map((e) => e.event_type)).toEqual(['CREATED', 'SHIPPED', 'DELIVERED']);
  });

  it('stops two simultaneous deliveries of the same shipment (row lock)', async () => {
    const [farmer, transporter] = [await loginAs('FARMER'), await loginAs('TRANSPORTER')];
    const batch = await makeBatch(farmer);
    await backdateCreation(batch.id);
    const market = await makeMarket('Race Market');
    const ship = await api().post('/shipments').set(transporter.auth)
      .send({ batch_id: batch.id, to_location_id: market.id, weight_kg: 995, shipped_at: iso(5 * HOUR) });

    const deliver = () => api().post(`/shipments/${ship.body.id}/deliver`).set(transporter.auth).send({ weight_kg: 990 });
    const statuses = (await Promise.all([deliver(), deliver()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('rejects a delivery time before the shipping time (database CHECK)', async () => {
    const [farmer, transporter] = [await loginAs('FARMER'), await loginAs('TRANSPORTER')];
    const batch = await makeBatch(farmer);
    await backdateCreation(batch.id);
    const market = await makeMarket('Test Market');
    const ship = await api().post('/shipments').set(transporter.auth)
      .send({ batch_id: batch.id, to_location_id: market.id, weight_kg: 990, shipped_at: iso(1 * HOUR) });
    const res = await api().post(`/shipments/${ship.body.id}/deliver`).set(transporter.auth)
      .send({ weight_kg: 990, delivered_at: iso(2 * HOUR) });
    expect(res.status).toBe(422);
  });
});

describe('audit chain', () => {
  it('is still valid after all the API activity', async () => {
    await makeBatch(await loginAs('FARMER'));
    expect(await sql.value('SELECT is_valid FROM audit_verify_chain()')).toBe(true);
  });
});
