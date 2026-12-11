// Database access: a connection pool, small query helpers, and the per-request
// transaction that tells PostgreSQL WHO is making the request.
import net from 'node:net';
import pg from 'pg';
import { config } from './config.js';

// Return BIGINT ids/counts as numbers, NUMERIC (weights, distances) as numbers,
// and DATE as a plain 'YYYY-MM-DD' string (no timezone shifting).
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));
pg.types.setTypeParser(1700, (v) => Number.parseFloat(v));
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 3000,
  max: 10,
});

// If an idle connection drops (e.g. the database restarts), log it instead of crashing the server.
// The pool simply opens a new connection for the next request.
pool.on('error', (err) => {
  console.error(`Idle database connection lost: ${err.message}`);
});

// Wrap a client (or the pool) with three helpers that use $1, $2... parameters.
// Parameters are always sent separately from the SQL text, so SQL injection is impossible.
export function helpers(client) {
  return {
    all: async (sql, params = []) => (await client.query(sql, params)).rows,
    one: async (sql, params = []) => (await client.query(sql, params)).rows[0] ?? null,
    value: async (sql, params = []) => {
      const row = (await client.query(sql, params)).rows[0];
      return row ? Object.values(row)[0] : null;
    },
    query: (sql, params = []) => client.query(sql, params),
  };
}

export const db = helpers(pool);

export function cleanIp(ip) {
  if (!ip) return null;
  return net.isIP(ip) ? ip : null; // the column type is inet: only real IPs
}

/**
 * Run `work(tx)` inside ONE transaction that acts as a given user.
 *
 * SET LOCAL ROLE app_user   -> the limited database role (no superuser powers)
 * set_config(..., true)     -> settings that only last until COMMIT/ROLLBACK
 *
 * Row-Level Security policies read app.current_role / app.current_user_id,
 * and the audit triggers record app.current_user_id and app.client_ip.
 * If `work` throws, everything is rolled back.
 */
export async function asUser({ role, userId = null, ip = null }, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_user');
    await client.query(
      `SELECT set_config('app.current_role', $1, true),
              set_config('app.current_user_id', $2, true),
              set_config('app.client_ip', $3, true)`,
      [role, userId == null ? '' : String(userId), cleanIp(ip) ?? ''],
    );
    const result = await work(helpers(client));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Write an application-level entry (LOGIN, VERIFY, ...) into the audit hash chain. */
export function audit(tx, { actorId = null, action, entity, entityId = null, details = null, ip = null }) {
  return tx.query(
    'SELECT audit_append($1, $2, $3, $4, NULL, $5::jsonb, $6::inet)',
    [actorId, action, entity, entityId == null ? null : String(entityId),
      details == null ? null : JSON.stringify(details), cleanIp(ip)],
  );
}

export async function databaseIsUp() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
