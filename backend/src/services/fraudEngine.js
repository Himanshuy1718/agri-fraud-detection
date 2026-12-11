// Fraud engine: runs the rule views (migrations/sql/005_fraud_engine.sql) and turns what they
// find into fraud flags. Two ways it runs:
//   - REALTIME:   right after an action (certificate issued, delivery recorded...), only the
//                 rules that action can trigger, only for the batch involved
//   - DAILY_SCAN: every enabled rule over all data (scripts/scan.js, run by a cron job)

import { asUser, audit, db } from '../db.js';

// rule code -> the view that lists its candidates
export const RULE_VIEWS = {
  CERT_REUSE: 'fraud_candidates_cert_reuse',
  DOUBLE_DELIVERY: 'fraud_candidates_double_delivery',
  IMPOSSIBLE_TRAVEL: 'fraud_candidates_impossible_travel',
  WEIGHT_ANOMALY: 'fraud_candidates_weight_anomaly',
  INSPECTOR_BIAS: 'fraud_candidates_inspector_bias',
  MASS_BALANCE: 'fraud_candidates_mass_balance',
  OVERSOLD: 'fraud_candidates_oversold',
  ML_ANOMALY: 'fraud_candidates_statistical',
};

/**
 * Run rules and raise flags.
 * @param tx       transaction helpers from db.js (asUser or db)
 * @param codes    rule codes to run (disabled rules are skipped)
 * @param source   'REALTIME' | 'DAILY_SCAN'
 * @param batchId  only candidates that involve this batch (real-time checks)
 * @param inspectorId  also candidates about this inspector (INSPECTOR_BIAS)
 * @returns one entry per candidate: { rule, flag_id, outcome, severity, score, summary }
 */
export async function runRules(tx, { codes = Object.keys(RULE_VIEWS), source, batchId = null, inspectorId = null }) {
  const enabled = await tx.all(
    'SELECT code FROM fraud_rules WHERE enabled AND code = ANY($1::text[])', [codes]);
  const results = [];
  for (const { code } of enabled) {
    const view = RULE_VIEWS[code];
    if (!view) continue;
    // Filter first (MATERIALIZED), then raise a flag for each remaining candidate.
    // @> on JSONB: "the evidence's batch_ids array contains this batch id"
    const rows = await tx.all(
      `WITH c AS MATERIALIZED (
         SELECT * FROM ${view} v
         WHERE ($3::bigint IS NULL AND $4::bigint IS NULL)
            OR v.evidence->'batch_ids' @> to_jsonb($3::bigint)
            OR v.evidence->'inspector_ids' @> to_jsonb($4::bigint)
       )
       SELECT c.*, r.flag_id, r.outcome
       FROM c
       CROSS JOIN LATERAL fraud_raise_flag($1, c.severity, c.score, c.evidence, c.dedupe_key, $2::detection_source) r
       ORDER BY c.score DESC`,
      [code, source, batchId, inspectorId]);
    for (const r of rows) {
      results.push({
        rule: code, flag_id: r.flag_id, outcome: r.outcome,
        severity: r.severity, score: r.score, summary: r.evidence.summary,
      });
    }
  }
  return results;
}

// Which rules each action can trigger (used for real-time checks)
export const REALTIME_RULES = {
  certificateIssued: ['CERT_REUSE', 'INSPECTOR_BIAS'],
  batchCreated: ['MASS_BALANCE'],
  eventRecorded: ['WEIGHT_ANOMALY'],
  saleRecorded: ['OVERSOLD'],
  shipmentDelivered: ['IMPOSSIBLE_TRAVEL', 'WEIGHT_ANOMALY', 'DOUBLE_DELIVERY'],
};

/** Real-time check for one batch; returns only flags that are new or got new evidence. */
export async function checkRealtime(tx, action, { batchId, inspectorId = null }) {
  const results = await runRules(tx, { codes: REALTIME_RULES[action], source: 'REALTIME', batchId, inspectorId });
  return results.filter((r) => r.outcome === 'CREATED' || r.outcome === 'UPDATED');
}

/** Totals per rule and outcome, for scan reports. */
export function summarise(results) {
  const byRule = {};
  for (const r of results) {
    byRule[r.rule] ??= { CREATED: 0, UPDATED: 0, UNCHANGED: 0, ALREADY_DECIDED: 0 };
    byRule[r.rule][r.outcome] += 1;
  }
  return byRule;
}

/**
 * The daily scan: every enabled rule over all data, as the SYSTEM role.
 * Logs a FRAUD_SCAN row in the audit chain and refreshes the dashboard statistics.
 */
export async function runDailyScan({ actorId = null } = {}) {
  const startedAt = Date.now();
  const results = await asUser({ role: 'SYSTEM', userId: actorId }, async (tx) => {
    const found = await runRules(tx, { source: 'DAILY_SCAN' });
    await audit(tx, {
      actorId, action: 'FRAUD_SCAN', entity: 'fraud_flags',
      details: { rules: summarise(found), candidates: found.length, ms: Date.now() - startedAt },
    });
    return found;
  });
  // Only the table owner may refresh a materialized view, so this runs outside the app role.
  // CONCURRENTLY: dashboards can keep reading the old numbers while it refreshes.
  await db.query('REFRESH MATERIALIZED VIEW CONCURRENTLY mv_flag_daily_stats');
  return {
    candidates: results.length,
    created: results.filter((r) => r.outcome === 'CREATED').length,
    updated: results.filter((r) => r.outcome === 'UPDATED').length,
    by_rule: summarise(results),
    ms: Date.now() - startedAt,
  };
}
