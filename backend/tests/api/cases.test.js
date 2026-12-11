// Cases and audit: the investigation workflow from flag to decision, and the audit log viewer.
import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { qrToken } from '../../src/lib/signing.js';
import { api, loginAs, sql } from './helpers.js';

const randomPdf = () => Buffer.concat([Buffer.from('%PDF-1.4 case-test '), crypto.randomBytes(16)]);

beforeAll(async () => {
  await sql.query(`INSERT INTO crop_profiles VALUES ('onion', 35000, 6, 1) ON CONFLICT DO NOTHING`);
});

async function makeBatch(farmer) {
  const farm = await api().post('/farms').set(farmer.auth).send({ name: 'Case Test Farm', lat: 19.9975, lon: 73.7898, acreage_ha: 10 });
  await api().put(`/farms/${farm.body.id}/crops`).set(farmer.auth).send({ crop_type: 'onion', area_ha: 5 });
  const batch = await api().post('/batches').set(farmer.auth)
    .send({ farm_id: farm.body.id, crop_type: 'onion', initial_weight_kg: 1000, harvest_date: new Date().toISOString().slice(0, 10) });
  return batch.body;
}

const issue = (inspector, batchId, pdf) => api().post('/certificates').set(inspector.auth)
  .field('batch_id', String(batchId)).field('grade', 'A')
  .attach('file', pdf, { filename: 'cert.pdf', contentType: 'application/pdf' });

/** A reused certificate: returns the CERT_REUSE flag id, both batches and both certificates. */
async function reuseScenario() {
  const [farmer, inspector] = [await loginAs('FARMER'), await loginAs('INSPECTOR')];
  const b1 = await makeBatch(farmer);
  const b2 = await makeBatch(farmer);
  const pdf = randomPdf();
  const original = (await issue(inspector, b1.id, pdf)).body;
  const copy = (await issue(inspector, b2.id, pdf)).body;
  const flagId = copy.fraud_flags.find((f) => f.rule === 'CERT_REUSE').flag_id;
  return { flagId, b1, b2, original, copy };
}

async function verifyResult(cert) {
  const row = await sql.one(
    `SELECT batch_id, floor(extract(epoch FROM issued_at) * 1000000)::bigint::text AS us FROM certificates WHERE id = $1`, [cert.id]);
  return (await api().get(`/verify/${cert.id}`).query({ sig: qrToken(cert.id, row.batch_id, row.us) })).body.result;
}

describe('case workflow', () => {
  it('goes from flag to FRAUD decision: certificate revoked, batch flagged, buyer sees INVALID', async () => {
    const analyst = await loginAs('ANALYST');
    const { flagId, b1, b2, original, copy } = await reuseScenario();

    const opened = await api().post('/cases').set(analyst.auth).send({ flag_id: flagId });
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({ status: 'ASSIGNED', assigned_to: analyst.id, rule_code: 'CERT_REUSE' });
    expect((await sql.one('SELECT status FROM fraud_flags WHERE id = $1', [flagId])).status).toBe('IN_CASE');
    const caseId = opened.body.id;

    // The same flag cannot get a second case
    expect((await api().post('/cases').set(analyst.auth).send({ flag_id: flagId })).status).toBe(409);

    // First note by the assignee: INVESTIGATING
    const note = await api().post(`/cases/${caseId}/notes`).set(analyst.auth).send({ note: 'Same PDF on two batches from one farm.' });
    expect(note.status).toBe(201);

    const file = await api().get(`/cases/${caseId}`).set(analyst.auth);
    expect(file.body.status).toBe('INVESTIGATING');
    expect(file.body.batches.map((b) => b.id).sort()).toEqual([b1.id, b2.id].sort());
    expect(file.body.certificates.map((c) => c.id)).toEqual(expect.arrayContaining([original.id, copy.id]));
    expect(file.body.notes).toHaveLength(1);
    expect(file.body.history.map((h) => h.entity_type)).toEqual(expect.arrayContaining(['cases', 'case_notes', 'fraud_flags']));

    // Decide: only the copy is revoked (the original certificate was genuine)
    const decided = await api().post(`/cases/${caseId}/decision`).set(analyst.auth)
      .send({ decision: 'FRAUD', note: 'The copy on the second batch is fraudulent.', revoke_certificate_ids: [copy.id] });
    expect(decided.status).toBe(200);
    expect(decided.body).toMatchObject({ status: 'CLOSED', decision: 'FRAUD', flag_status: 'CONFIRMED' });
    expect(decided.body.revoked_certificate_ids).toEqual([copy.id]);

    expect(await verifyResult(copy)).toBe('INVALID');
    expect((await sql.one('SELECT status FROM certificates WHERE id = $1', [original.id])).status).toBe('VALID');
    expect((await sql.one('SELECT status FROM batches WHERE id = $1', [b2.id])).status).toBe('FLAGGED');

    // A closed case cannot be changed
    expect((await api().post(`/cases/${caseId}/notes`).set(analyst.auth).send({ note: 'late' })).status).toBe(409);
  });

  it('NOT_FRAUD dismisses the flag and leaves certificates alone', async () => {
    const analyst = await loginAs('ANALYST');
    const { flagId, copy } = await reuseScenario();
    const caseId = (await api().post('/cases').set(analyst.auth).send({ flag_id: flagId })).body.id;
    const res = await api().post(`/cases/${caseId}/decision`).set(analyst.auth)
      .send({ decision: 'NOT_FRAUD', note: 'Both batches are the same lot, recorded twice by mistake.' });
    expect(res.body).toMatchObject({ decision: 'NOT_FRAUD', flag_status: 'DISMISSED' });
    expect((await sql.one('SELECT status FROM certificates WHERE id = $1', [copy.id])).status).toBe('VALID');
  });

  it('only lets the assigned analyst decide, and requires assignment first', async () => {
    const [opener, other, admin] = [await loginAs('ANALYST'), await loginAs('ANALYST'), await loginAs('ADMIN')];
    const { flagId } = await reuseScenario();
    const caseId = (await api().post('/cases').set(opener.auth).send({ flag_id: flagId, assign_to_me: false })).body.id;

    const decide = (user) => api().post(`/cases/${caseId}/decision`).set(user.auth)
      .send({ decision: 'NOT_FRAUD', note: 'Checked the paperwork.' });
    expect((await decide(opener)).status).toBe(409); // still OPEN: nobody assigned

    const assigned = await api().patch(`/cases/${caseId}`).set(opener.auth).send({ assigned_to: other.id });
    expect(assigned.body).toMatchObject({ status: 'ASSIGNED', assigned_to: other.id });
    expect((await decide(opener)).status).toBe(403); // not the assignee
    expect((await decide(admin)).status).toBe(200); // admins may always decide
  });

  it('refuses to assign a case to a non-analyst, revoke certificates outside the evidence, or skip the reason', async () => {
    const [analyst, farmer] = [await loginAs('ANALYST'), await loginAs('FARMER')];
    const { flagId } = await reuseScenario();
    const caseId = (await api().post('/cases').set(analyst.auth).send({ flag_id: flagId })).body.id;

    expect((await api().patch(`/cases/${caseId}`).set(analyst.auth).send({ assigned_to: farmer.id })).status).toBe(422);
    expect((await api().post(`/cases/${caseId}/decision`).set(analyst.auth)
      .send({ decision: 'FRAUD', note: 'Revoking something unrelated.', revoke_certificate_ids: [999999] })).status).toBe(422);
    expect((await api().post(`/cases/${caseId}/decision`).set(analyst.auth).send({ decision: 'FRAUD', note: '' })).status).toBe(422);
    expect((await api().get('/cases').set(farmer.auth)).status).toBe(403);
  });

  it('a decided flag is not raised again by the next scan', async () => {
    const analyst = await loginAs('ANALYST');
    const { flagId } = await reuseScenario();
    const caseId = (await api().post('/cases').set(analyst.auth).send({ flag_id: flagId })).body.id;
    await api().post(`/cases/${caseId}/decision`).set(analyst.auth).send({ decision: 'NOT_FRAUD', note: 'Same lot recorded twice.' });

    const before = await sql.value(`SELECT count(*) FROM fraud_flags WHERE rule_code = 'CERT_REUSE'`);
    await api().post('/fraud/scan').set(analyst.auth);
    expect(await sql.value(`SELECT count(*) FROM fraud_flags WHERE rule_code = 'CERT_REUSE'`)).toBe(before);
  });
});

describe('audit log viewer', () => {
  it('lets admins search the log and check the chain; others get 403', async () => {
    const [admin, analyst] = [await loginAs('ADMIN'), await loginAs('ANALYST')];
    const { flagId } = await reuseScenario();
    const caseId = (await api().post('/cases').set(analyst.auth).send({ flag_id: flagId })).body.id;

    const log = await api().get('/audit').query({ entity_type: 'cases', entity_id: String(caseId) }).set(admin.auth);
    expect(log.status).toBe(200);
    expect(log.body.items[0]).toMatchObject({ action: 'INSERT', actor_id: analyst.id });
    expect(log.body.items[0].row_hash).toMatch(/^[0-9a-f]{64}$/);

    const failed = await api().post('/auth/login').send({ email: analyst.email, password: 'wrong-password' });
    expect(failed.status).toBe(401);
    const logins = await api().get('/audit').query({ action: 'LOGIN_FAILED', actor_id: analyst.id }).set(admin.auth);
    expect(logins.body.total).toBe(1);

    const chain = await api().get('/audit/verify').set(admin.auth);
    expect(chain.body).toMatchObject({ is_valid: true });
    expect((await api().get('/audit').set(analyst.auth)).status).toBe(403);
  });

  it('never exposes password hashes', async () => {
    const admin = await loginAs('ADMIN');
    const log = await api().get('/audit').query({ entity_type: 'users', limit: 20 }).set(admin.auth);
    expect(log.body.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(log.body)).not.toContain('password_hash');
  });
});
