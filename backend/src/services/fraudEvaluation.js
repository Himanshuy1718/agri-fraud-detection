// Accuracy report: compares the fraud flags with the fraud the seed script planted
// (scripts/planted_fraud.json), per rule.
//   true positive  (TP) = planted case that was flagged
//   false negative (FN) = planted case that was missed
//   false positive (FP) = flag that is not a planted case
//   precision = TP / (TP + FP)   "when it raises a flag, how often is it right?"
//   recall    = TP / (TP + FN)   "of the real fraud, how much did it catch?"
// The statistical anomaly score has no planted answer key; for it we report how many of
// its flags land on batches that have planted fraud.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLANTED_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'planted_fraud.json');

// How to turn a planted case and a flag into the same comparable key, per rule
const KEYS = {
  CERT_REUSE: { planted: (p) => p.cert_hash, flag: (e) => e.cert_hash },
  DOUBLE_DELIVERY: { planted: (p) => String(p.batch_id), flag: (e) => String(e.batch_ids[0]) },
  IMPOSSIBLE_TRAVEL: { planted: (p) => String(p.shipment_id), flag: (e) => String(e.shipment_ids[0]) },
  WEIGHT_ANOMALY: { planted: (p) => String(p.batch_id), flag: (e) => String(e.batch_ids[0]) },
  INSPECTOR_BIAS: { planted: (p) => String(p.inspector_id), flag: (e) => String(e.inspector_ids[0]) },
  MASS_BALANCE: { planted: (p) => `${p.farm_id}:${p.crop_type}`, flag: (e) => `${e.farm_ids[0]}:${e.crop}` },
  OVERSOLD: { planted: (p) => String(p.batch_id), flag: (e) => String(e.batch_ids[0]) },
};

const ratio = (a, b) => (b === 0 ? null : Math.round((a / b) * 1000) / 1000);

export async function loadPlanted(file = PLANTED_FILE) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

/** Builds the report from the flags in the database (any status: decided flags count too). */
export async function evaluate(tx, planted) {
  const flags = await tx.all('SELECT id, rule_code, evidence FROM fraud_flags ORDER BY id');
  const rules = [];
  let totals = { tp: 0, fp: 0, fn: 0 };

  for (const [code, key] of Object.entries(KEYS)) {
    const truth = new Set((planted[code] ?? []).map(key.planted));
    const found = new Map();
    for (const f of flags.filter((x) => x.rule_code === code)) found.set(key.flag(f.evidence), f.id);

    const tp = [...truth].filter((k) => found.has(k)).length;
    const fn = truth.size - tp;
    const extra = [...found.entries()].filter(([k]) => !truth.has(k));
    totals = { tp: totals.tp + tp, fp: totals.fp + extra.length, fn: totals.fn + fn };
    rules.push({
      rule: code, planted: truth.size, flagged: found.size,
      true_positives: tp, false_negatives: fn, false_positives: extra.length,
      precision: ratio(tp, tp + extra.length), recall: ratio(tp, truth.size),
      missed: [...truth].filter((k) => !found.has(k)),
      extra_flag_ids: extra.map(([, id]) => id),
    });
  }

  // Statistical layer: overlap with batches that have planted fraud
  const fraudBatches = new Set([
    ...['DOUBLE_DELIVERY', 'IMPOSSIBLE_TRAVEL', 'WEIGHT_ANOMALY', 'OVERSOLD'].flatMap((c) => (planted[c] ?? []).map((p) => String(p.batch_id))),
    ...(planted.CERT_REUSE ?? []).flatMap((p) => p.batch_ids.map(String)),
  ]);
  const ml = flags.filter((f) => f.rule_code === 'ML_ANOMALY');
  const mlOnFraud = ml.filter((f) => f.evidence.batch_ids.some((b) => fraudBatches.has(String(b)))).length;

  return {
    overall: {
      ...totals,
      precision: ratio(totals.tp, totals.tp + totals.fp),
      recall: ratio(totals.tp, totals.tp + totals.fn),
    },
    rules,
    statistical_anomaly: {
      flags: ml.length,
      on_batches_with_planted_fraud: mlOnFraud,
      share: ratio(mlOnFraud, ml.length),
      note: 'No answer key for this layer: it points analysts at unusual shipments rather than proving fraud.',
    },
    note: 'False positives can also come from your own demo actions (e.g. reusing a certificate in Swagger).',
  };
}
