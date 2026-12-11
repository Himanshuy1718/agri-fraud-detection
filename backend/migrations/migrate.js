// Tiny migration runner: applies the .sql files in migrations/sql in order and
// records each applied version in the schema_migrations table.
//
//   npm run migrate        -> apply everything not yet applied
//   npm run migrate:down   -> roll everything back (used by CI and seed --reset)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const SQL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sql');

// Each migration: the SQL files to run going up, and coming down.
export const MIGRATIONS = [
  {
    version: '0001_initial_schema',
    up: ['001_schema.sql', '002_audit.sql', '003_security.sql'],
    down: ['down_all.sql'],
  },
  {
    version: '0002_batch_code_sequence',
    up: ['004_batch_code_seq.sql'],
    downSql: 'DROP SEQUENCE IF EXISTS batch_code_seq;',
  },
  {
    version: '0003_fraud_engine',
    up: ['005_fraud_engine.sql'],
    downSql: `
      DROP FUNCTION IF EXISTS fraud_raise_flag(TEXT, severity_level, INT, JSONB, TEXT, detection_source);
      DROP VIEW IF EXISTS fraud_candidates_cert_reuse, fraud_candidates_double_delivery,
        fraud_candidates_impossible_travel, fraud_candidates_weight_anomaly,
        fraud_candidates_inspector_bias, fraud_candidates_mass_balance, fraud_candidates_statistical;
      UPDATE fraud_rules SET name = 'Statistical outlier',
        description = 'Isolation Forest marks the shipment pattern as unusual.',
        threshold = '{"contamination": 0.02}' WHERE code = 'ML_ANOMALY';`,
  },
  {
    version: '0004_self_signup',
    up: ['006_signup.sql'],
    downSql: `
      DROP INDEX IF EXISTS users_pending_idx;
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_review_ck,
        DROP CONSTRAINT IF EXISTS users_selfsignup_roles_ck,
        DROP COLUMN IF EXISTS review_note, DROP COLUMN IF EXISTS reviewed_at,
        DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS signup_note,
        DROP COLUMN IF EXISTS phone, DROP COLUMN IF EXISTS status;
      DROP TYPE IF EXISTS account_status;`,
  },
  {
    version: '0005_passwords',
    up: ['007_passwords.sql'],
    downSql: `ALTER TABLE users DROP COLUMN IF EXISTS password_changed_at,
      DROP COLUMN IF EXISTS token_version, DROP COLUMN IF EXISTS must_change_password;`,
  },
  {
    version: '0006_buyer_events',
    up: ['008_buyer_events.sql'],
    downSql: `
      DROP POLICY batch_events_insert ON batch_events;
      CREATE POLICY batch_events_insert ON batch_events FOR INSERT
        WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM', 'WAREHOUSE', 'TRANSPORTER', 'FARMER')
                    AND (app_role() IN ('ADMIN', 'SYSTEM') OR recorded_by = app_user_id()));`,
  },
  {
    version: '0007_sales',
    up: ['009_sales.sql'],
    down: ['009_sales_down.sql'],
  },
  {
    version: '0008_trace_recall',
    up: ['010_trace_recall.sql'],
    down: ['010_trace_recall_down.sql'],
  },
  {
    version: '0009_notifications',
    up: ['011_notifications.sql'],
    down: ['011_notifications_down.sql'],
  },
];

async function runFiles(client, files) {
  for (const file of files) {
    const sql = await fs.readFile(path.join(SQL_DIR, file), 'utf8');
    // No parameters -> the whole file (many statements, $$ functions, DO blocks) runs at once
    await client.query(sql);
  }
}

async function applied(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await client.query('SELECT version FROM schema_migrations');
  return new Set(rows.map((r) => r.version));
}

/** Each migration runs in its own transaction: it either fully applies or not at all. */
export async function migrateUp(databaseUrl, log = console.log) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const done = await applied(client);
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      await client.query('BEGIN');
      try {
        await runFiles(client, m.up);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
        await client.query('COMMIT');
        log(`  applied ${m.version}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

export async function migrateDown(databaseUrl, log = console.log) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const done = await applied(client);
    for (const m of [...MIGRATIONS].reverse()) {
      if (!done.has(m.version)) continue;
      await client.query('BEGIN');
      try {
        if (m.down) await runFiles(client, m.down);
        if (m.downSql) await client.query(m.downSql);
        await client.query('DELETE FROM schema_migrations WHERE version = $1', [m.version]);
        await client.query('COMMIT');
        log(`  rolled back ${m.version}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

// Command line: node migrations/migrate.js up|down
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { config } = await import('../src/config.js');
  const direction = process.argv[2] || 'up';
  try {
    if (direction === 'up') await migrateUp(config.databaseUrl);
    else if (direction === 'down') await migrateDown(config.databaseUrl);
    else throw new Error(`Unknown direction "${direction}" (use up or down)`);
    console.log(`Migrations ${direction}: done`);
  } catch (err) {
    console.error(`Migration failed: ${err.message}`);
    process.exitCode = 1;
  }
}
