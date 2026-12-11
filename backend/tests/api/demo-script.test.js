// The demo script from plan.md §16, step by step, as an automated test. If this passes
// in CI, the live demo in front of the evaluator works the same way.
import { beforeAll, describe, expect, it } from 'vitest';
import { api, loginAs, sql } from './helpers.js';

const HOUR = 3600 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const sigOf = (cert) => new URL(cert.verify_url).searchParams.get('sig');
const asBuffer = (req) => req.buffer(true).parse((res, cb) => {
  const parts = [];
  res.on('data', (c) => parts.push(c));
  res.on('end', () => cb(null, Buffer.concat(parts)));
});

const who = {};
const s = {}; // what the steps hand to each other

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('tomato', 60000, 8, 1) ON CONFLICT DO NOTHING`);
  for (const role of ['FARMER', 'INSPECTOR', 'BUYER', 'TRANSPORTER', 'ANALYST', 'ADMIN']) who[role] = await loginAs(role);
});

async function newBatch(kg) {
  const res = await api().post('/batches').set(who.FARMER.auth)
    .send({ farm_id: s.farm.id, crop_type: 'tomato', initial_weight_kg: kg, harvest_date: new Date().toISOString().slice(0, 10) });
  expect(res.status).toBe(201);
  return res.body;
}

describe('demo script', () => {
  it('1. farmer creates batch B1: 1,000 kg of tomatoes', async () => {
    s.farm = (await api().post('/farms').set(who.FARMER.auth).send({ name: 'Demo Farm Nashik', lat: 19.9975, lon: 73.7898, acreage_ha: 4 })).body;
    await api().put(`/farms/${s.farm.id}/crops`).set(who.FARMER.auth).send({ crop_type: 'tomato', area_ha: 2 });
    s.b1 = await newBatch(1000);
    s.b2 = await newBatch(900);
    expect(s.b1.timeline[0].event_type).toBe('CREATED');
  });

  it('2. inspector issues a certificate for B1 with a QR code: VALID', async () => {
    const gen = await api().post('/certificates/generate').set(who.INSPECTOR.auth).send({ batch_id: s.b1.id, grade: 'A' });
    expect(gen.status).toBe(201);
    s.cert = gen.body;
    expect((await api().get(`/certificates/${s.cert.id}/qr`).set(who.INSPECTOR.auth)).headers['content-type']).toBe('image/png');
    expect((await api().get(`/verify/${s.cert.id}`).query({ sig: sigOf(s.cert) })).body.result).toBe('VALID');
  });

  it('3. the same PDF is uploaded for batch B2: CERT_REUSE HIGH flag at once', async () => {
    const pdf = (await asBuffer(api().get(s.cert.file_url).set(who.INSPECTOR.auth))).body;
    const res = await api().post('/certificates').set(who.INSPECTOR.auth)
      .field('batch_id', String(s.b2.id)).field('grade', 'A')
      .attach('file', pdf, { filename: 'certificate.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(201);
    s.copy = res.body;
    const flag = res.body.fraud_flags.find((f) => f.rule === 'CERT_REUSE');
    expect(flag.severity).toBe('HIGH');
    s.reuseFlag = flag.flag_id;
  });

  it('4. buyer scans the QR: FLAGGED warning with the batch trace', async () => {
    const res = await api().get(`/verify/${s.cert.id}`).query({ sig: sigOf(s.cert) });
    expect(res.body.result).toBe('FLAGGED');
    expect(res.body.reasons.join(' ')).toMatch(/also attached to other batch/);
    expect(res.body.timeline.length).toBeGreaterThan(0);
  });

  it('5. transporter records Nashik to Kolkata (about 1,500 km) in 1 hour: IMPOSSIBLE_TRAVEL', async () => {
    await sql.query(`UPDATE batch_events SET event_time = now() - interval '1 day' WHERE batch_id = $1`, [s.b1.id]);
    const market = (await api().post('/admin/locations').set(who.ADMIN.auth)
      .send({ name: 'Demo Market Kolkata', type: 'MARKET', lat: 22.5726, lon: 88.3639 })).body;
    const ship = await api().post('/shipments').set(who.TRANSPORTER.auth)
      .send({ batch_id: s.b1.id, to_location_id: market.id, weight_kg: 1000, shipped_at: iso(HOUR) });
    expect(ship.status).toBe(201);
    const done = await api().post(`/shipments/${ship.body.id}/deliver`).set(who.TRANSPORTER.auth).send({ weight_kg: 995, delivered_at: iso(0) });
    expect(done.body.fraud_flags.map((f) => f.rule)).toContain('IMPOSSIBLE_TRAVEL');
  });

  it('6. analyst opens a case from the flag, sees the evidence, adds a note, closes it as FRAUD', async () => {
    const stats = await api().get('/fraud/stats').set(who.ANALYST.auth);
    expect(stats.status).toBe(200);

    const opened = await api().post('/cases').set(who.ANALYST.auth).send({ flag_id: s.reuseFlag });
    expect(opened.status).toBe(201);
    s.caseId = opened.body.id;

    const file = (await api().get(`/cases/${s.caseId}`).set(who.ANALYST.auth)).body;
    expect(file.batches.map((b) => b.id).sort()).toEqual([s.b1.id, s.b2.id].sort());
    expect(file.certificates.map((c) => c.id)).toEqual(expect.arrayContaining([s.cert.id, s.copy.id]));

    expect((await api().post(`/cases/${s.caseId}/notes`).set(who.ANALYST.auth)
      .send({ note: 'Same PDF on two batches. Called the farm: B2 never had an inspection.' })).status).toBe(201);
    const decided = await api().post(`/cases/${s.caseId}/decision`).set(who.ANALYST.auth)
      .send({ decision: 'FRAUD', note: 'Certificate reused on a second batch.' });
    expect(decided.status).toBe(200);
  });

  it('7. buyer scans again: INVALID (revoked)', async () => {
    const res = await api().get(`/verify/${s.cert.id}`).query({ sig: sigOf(s.cert) });
    expect(res.body.result).toBe('INVALID');
    expect(res.body.reasons.join(' ')).toMatch(/revoked/);
  });

  it('8. the audit log shows the verifications and the decision, and the hash chain is intact', async () => {
    const verifies = await api().get('/audit').query({ action: 'VERIFY', entity_id: s.cert.id }).set(who.ADMIN.auth);
    expect(verifies.body.total).toBeGreaterThanOrEqual(3);
    const caseLog = await api().get('/audit').query({ entity_type: 'cases', entity_id: s.caseId }).set(who.ADMIN.auth);
    expect(caseLog.body.items.some((r) => r.new_value?.decision === 'FRAUD')).toBe(true);
    expect((await api().get('/audit/verify').set(who.ADMIN.auth)).body.is_valid).toBe(true);
  });
});
