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
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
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
