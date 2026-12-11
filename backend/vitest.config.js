// Test settings. Tests run against a SEPARATE database (<name>_test) that is
// recreated on every run, so the demo data in the main database is never touched.
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { defineConfig } from 'vitest/config';

dotenv.config({ path: ['.env', '../.env'], quiet: true });

const base = (process.env.DATABASE_URL || 'postgresql://agri:agri@127.0.0.1:55432/agri_fraud')
  .replace('postgresql+psycopg://', 'postgresql://');
const cut = base.lastIndexOf('/');
const dbName = base.slice(cut + 1);
const testDbUrl = `${base.slice(0, cut)}/${dbName.endsWith('_test') ? dbName : `${dbName}_test`}`;
const tmp = path.join(os.tmpdir(), 'agritrust-tests');

// Visible to globalSetup (this process) and to the test workers (via test.env)
const env = {
  DATABASE_URL: testDbUrl,
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  SIGNING_KEY_PATH: path.join(tmp, 'signing_key.pem'),
  JWT_SECRET: 'test-secret',
  ENVIRONMENT: 'test',
};
Object.assign(process.env, env);

export default defineConfig({
  test: {
    env,
    globalSetup: ['tests/global-setup.js'],
    fileParallelism: false, // one database: run test files one after another
    testTimeout: 15000,
    // npm run test:coverage -> which lines of src/ the tests run (report in coverage/)
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['src/server.js', 'src/openapi.js'],
      reporter: ['text-summary', 'text', 'html'],
    },
  },
});
