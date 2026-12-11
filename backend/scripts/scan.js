// Daily fraud scan: runs every enabled rule over all data and raises flags.
// Run by hand with `npm run scan`; in the cloud a cron job runs it once a day (Phase 7).
import { pool } from '../src/db.js';
import { runDailyScan } from '../src/services/fraudEngine.js';

try {
  console.log('Running fraud scan...');
  const r = await runDailyScan();
  console.log(`Done in ${r.ms} ms: ${r.candidates} suspicious items, ${r.created} new flags, ${r.updated} updated.`);
  console.table(Object.fromEntries(Object.entries(r.by_rule).map(([rule, o]) => [rule, {
    new: o.CREATED, updated: o.UPDATED, already_flagged: o.UNCHANGED, already_decided: o.ALREADY_DECIDED,
  }])));
} catch (err) {
  console.error(`Scan failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
