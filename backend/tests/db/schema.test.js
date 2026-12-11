// Constraints and indexes that protect data quality.
import { describe, expect, it } from 'vitest';
import { makeBatch, makeCertificate, makeFarm, makeLocation, makeUser, useTransaction } from './helpers.js';

const t = useTransaction();

async function farmerWithBatch() {
  const farmer = await makeUser(t.db, 'FARMER');
  return { farmer, batch: await makeBatch(t.db, await makeFarm(t.db, farmer), farmer) };
}

describe('schema constraints', () => {
  it('rejects a negative weight', async () => {
    const { farmer, batch } = await farmerWithBatch();
    const loc = await makeLocation(t.db);
    await expect(t.db.query(
      `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
       VALUES ($1, 'CREATED', $2, -5, now(), $3)`, [batch, loc, farmer])).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects delivery before shipping', async () => {
    const { batch } = await farmerWithBatch();
    const params = [batch, await makeUser(t.db, 'TRANSPORTER'), await makeLocation(t.db), await makeLocation(t.db, 'MARKET')];
    await expect(t.db.query(
      `INSERT INTO shipments (batch_id, transporter_id, from_location_id, to_location_id, distance_km, shipped_at, delivered_at)
       VALUES ($1, $2, $3, $4, 100, now(), now() - interval '1 hour')`, params)).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects an invalid role', async () => {
    await expect(t.db.query(`INSERT INTO users (name, email, password_hash, role)
                             VALUES ('X', 'x@example.com', 'h', 'HACKER')`)).rejects.toMatchObject({ code: '22P02' });
  });

  it('treats emails as unique ignoring case', async () => {
    await t.db.query(`INSERT INTO users (name, email, password_hash, role) VALUES ('A', 'Same@Example.com', 'h', 'BUYER')`);
    await expect(t.db.query(`INSERT INTO users (name, email, password_hash, role)
                             VALUES ('B', 'same@example.com', 'h', 'BUYER')`)).rejects.toMatchObject({ code: '23505' });
  });

  it('stores a reused certificate hash instead of rejecting it (it is evidence)', async () => {
    const farmer = await makeUser(t.db, 'FARMER');
    const inspector = await makeUser(t.db, 'INSPECTOR');
    const farm = await makeFarm(t.db, farmer);
    await makeCertificate(t.db, await makeBatch(t.db, farm, farmer), inspector, 'same pdf');
    await makeCertificate(t.db, await makeBatch(t.db, farm, farmer), inspector, 'same pdf');
    expect(await t.db.value(`SELECT count(DISTINCT batch_id) FROM certificates
                             WHERE cert_hash = encode(sha256('same pdf'::bytea), 'hex')`)).toBe(2);
  });

  it('allows only one open flag per problem', async () => {
    const sql = `INSERT INTO fraud_flags (rule_code, severity, score, evidence, dedupe_key, detected_by, status)
                 VALUES ('CERT_REUSE', 'HIGH', 90, '{}', 'hash:abc', 'REALTIME', 'NEW') RETURNING id`;
    const first = await t.db.value(sql);
    await t.db.query('SAVEPOINT s');
    await expect(t.db.query(sql)).rejects.toMatchObject({ code: '23505' });
    await t.db.query('ROLLBACK TO SAVEPOINT s');
    // Once the first flag is dismissed, the same problem may be flagged again
    await t.db.query(`UPDATE fraud_flags SET status = 'DISMISSED' WHERE id = $1`, [first]);
    expect(await t.db.value(sql)).not.toBe(first);
  });

  it('requires a decision before a case can be closed', async () => {
    const analyst = await makeUser(t.db, 'ANALYST');
    const flag = await t.db.value(`INSERT INTO fraud_flags (rule_code, severity, score, evidence, dedupe_key, detected_by)
                                   VALUES ('CERT_REUSE', 'HIGH', 90, '{}', 'hash:xyz', 'REALTIME') RETURNING id`);
    await expect(t.db.query(`INSERT INTO cases (flag_id, opened_by, assigned_to, status) VALUES ($1, $2, $2, 'CLOSED')`,
      [flag, analyst])).rejects.toMatchObject({ code: '23514' });
  });
});
