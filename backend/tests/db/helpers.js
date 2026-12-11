// Database-test helpers. Every test runs inside ONE transaction that is rolled
// back afterwards, so tests never leave data behind (not even audit rows).
import crypto from 'node:crypto';
import { afterEach, beforeEach } from 'vitest';
import pg from 'pg';
import { helpers } from '../../src/db.js';

/** Call at the top of a test file; use ctx.db inside tests. */
export function useTransaction() {
  const ctx = {};
  beforeEach(async () => {
    ctx.client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await ctx.client.connect();
    await ctx.client.query('BEGIN');
    ctx.db = helpers(ctx.client);
  });
  afterEach(async () => {
    await ctx.client.query('ROLLBACK');
    await ctx.client.end();
  });
  return ctx;
}

const uid = () => crypto.randomUUID().slice(0, 10);
const id = async (db, sql, params) => (await db.one(`${sql} RETURNING id`, params)).id;

export const makeUser = (db, role) =>
  id(db, 'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)',
    ['Test User', `test-${uid()}@example.com`, 'not-a-real-hash', role]);

export const makeLocation = (db, kind = 'FARM') =>
  id(db, 'INSERT INTO locations (name, type, lat, lon) VALUES ($1, $2, 19.0, 73.0)', [`Test ${kind}`, kind]);

export async function makeCrop(db) {
  await db.query(`INSERT INTO crop_profiles VALUES ('testcrop', 10000, 5, 1) ON CONFLICT (crop_type) DO NOTHING`);
  return 'testcrop';
}

export async function makeFarm(db, farmerId) {
  return id(db, 'INSERT INTO farms (farmer_id, location_id, name, acreage_ha) VALUES ($1, $2, $3, 10)',
    [farmerId, await makeLocation(db), 'Test Farm']);
}

export async function makeBatch(db, farmId, farmerId) {
  return id(db, `INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by)
                 VALUES ($1, $2, $3, 1000, current_date, $4)`, [`TEST-${uid()}`, farmId, await makeCrop(db), farmerId]);
}

export function makeCertificate(db, batchId, inspectorId, content) {
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  return id(db, `INSERT INTO certificates (batch_id, inspector_id, grade, valid_until, cert_hash, s3_key)
                 VALUES ($1, $2, 'A', now() + interval '180 days', $3, 'test/cert.pdf')`, [batchId, inspectorId, hash]);
}
