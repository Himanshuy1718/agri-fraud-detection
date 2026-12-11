// Accuracy report: how well did the fraud engine find the fraud the seed planted?
// Run after `npm run scan` with `npm run evaluate`. Add --strict to fail (exit 1) if any
// planted case was missed; CI uses that.
import { db, pool } from '../src/db.js';
import { evaluate, loadPlanted } from '../src/services/fraudEvaluation.js';

const pct = (x) => (x == null ? '-' : `${Math.round(x * 100)}%`);

try {
  const report = await evaluate(db, await loadPlanted());
  console.log('Fraud engine accuracy against the planted fraud:\n');
  console.table(Object.fromEntries(report.rules.map((r) => [r.rule, {
    planted: r.planted, flagged: r.flagged, caught: r.true_positives,
    missed: r.false_negatives, false_alarms: r.false_positives,
    precision: pct(r.precision), recall: pct(r.recall),
  }])));
  const o = report.overall;
  console.log(`Overall: precision ${pct(o.precision)}, recall ${pct(o.recall)} `
    + `(${o.tp} caught, ${o.fn} missed, ${o.fp} false alarms)`);
  const s = report.statistical_anomaly;
  console.log(`Statistical anomaly layer: ${s.flags} unusual shipments, `
    + `${s.on_batches_with_planted_fraud} of them on batches with planted fraud (${pct(s.share)}).`);
  if (o.fp > 0) console.log(`Note: ${report.note}`);
  if (process.argv.includes('--strict') && o.fn > 0) {
    console.error('Some planted fraud was missed.');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`Evaluation failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
