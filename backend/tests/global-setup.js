// Runs once before all tests: create a fresh, fully migrated test database.
import pg from 'pg';
import { migrateUp } from '../migrations/migrate.js';

export default async function setup() {
  const url = process.env.DATABASE_URL;
  const cut = url.lastIndexOf('/');
  const dbName = url.slice(cut + 1);
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset a non-test database: ${dbName}`);

  // Connect to the built-in "postgres" database to drop/create the test database
  const admin = new pg.Client({ connectionString: `${url.slice(0, cut)}/postgres`, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
  } catch {
    throw new Error('Database not reachable. Start it with: docker compose up -d');
  }
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  await migrateUp(url, () => {});
}
