// Fraud flags and rules: what the analyst dashboard reads (Phase 4-5 builds cases on top).
import { Router } from 'express';
import { asUser, audit } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { schemas } from '../schemas.js';
import { RULE_VIEWS, runDailyScan } from '../services/fraudEngine.js';
import { evaluate, loadPlanted } from '../services/fraudEvaluation.js';

const router = Router();
router.use('/fraud', requireAuth, requireRoles('ANALYST'));

const FLAG_SQL = `
  SELECT f.id, f.rule_code, r.name AS rule_name, f.severity, f.score, f.status, f.detected_by,
         f.created_at, f.evidence->>'summary' AS summary, f.evidence
  FROM fraud_flags f JOIN fraud_rules r ON r.code = f.rule_code`;

// List flags, worst first. Filters: status, severity, rule, batch_id; paging with limit/offset.
router.get('/fraud/flags', async (req, res) => {
  const q = schemas.flagQuery.parse(req.query);
  const statuses = q.status === 'OPEN' ? ['NEW', 'IN_CASE'] : q.status ? [q.status] : null;
  const result = await asUser(identity(req), async (tx) => {
    const where = `
      WHERE ($1::flag_status[] IS NULL OR f.status = ANY($1))
        AND ($2::severity_level IS NULL OR f.severity = $2)
        AND ($3::text IS NULL OR f.rule_code = $3)
        AND ($4::bigint IS NULL OR f.evidence->'batch_ids' @> to_jsonb($4::bigint))`;
    const params = [statuses, q.severity ?? null, q.rule ?? null, q.batch_id ?? null];
    const total = await tx.value(`SELECT count(*) FROM fraud_flags f ${where}`, params);
    const items = await tx.all(
      `${FLAG_SQL} ${where} ORDER BY f.severity DESC, f.score DESC, f.id DESC LIMIT $5 OFFSET $6`,
      [...params, q.limit, q.offset]);
    return { total, limit: q.limit, offset: q.offset, items };
  });
  res.json(result);
});

// Counts for the dashboard cards: open flags by severity and by rule, plus the daily trend
router.get('/fraud/stats', async (req, res) => {
  res.json(await asUser(identity(req), async (tx) => ({
    open_by_severity: await tx.all(
      `SELECT severity, count(*) AS count FROM fraud_flags WHERE status IN ('NEW', 'IN_CASE')
       GROUP BY severity ORDER BY severity DESC`),
    open_by_rule: await tx.all(
      `SELECT f.rule_code, r.name, count(*) AS count FROM fraud_flags f JOIN fraud_rules r ON r.code = f.rule_code
       WHERE f.status IN ('NEW', 'IN_CASE') GROUP BY f.rule_code, r.name ORDER BY count DESC`),
    // From the materialized view: fast, refreshed by the daily scan
    daily: await tx.all(
      `SELECT day, sum(flag_count) AS flags FROM mv_flag_daily_stats
       WHERE day > current_date - 30 GROUP BY day ORDER BY day`),
  })));
});

// How well the engine finds the fraud the seed planted (precision / recall per rule)
router.get('/fraud/report', async (req, res) => {
  let planted;
  try {
    planted = await loadPlanted();
  } catch {
    throw new HttpError(404, 'No planted-fraud answer key (scripts/planted_fraud.json); run the seed first');
  }
  res.json(await asUser(identity(req), (tx) => evaluate(tx, planted)));
});

// One flag with the details of the batches it involves
router.get('/fraud/flags/:id', async (req, res) => {
  const flagId = schemas.idParam.parse(req.params.id);
  const flag = await asUser(identity(req), async (tx) => {
    const f = await tx.one(`${FLAG_SQL} WHERE f.id = $1`, [flagId]);
    if (!f) return null;
    f.batches = await tx.all(
      `SELECT b.id, b.batch_code, b.crop_type, b.status, fa.name AS farm
       FROM batches b JOIN farms fa ON fa.id = b.farm_id
       WHERE b.id = ANY(SELECT jsonb_array_elements_text(coalesce($1::jsonb, '[]'))::bigint)
       ORDER BY b.id`, [JSON.stringify(f.evidence.batch_ids ?? [])]);
    return f;
  });
  if (!flag) throw new HttpError(404, 'Flag not found');
  res.json(flag);
});

// The rules and their tunable thresholds
router.get('/fraud/rules', async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT r.code, r.name, r.description, r.severity, r.threshold, r.enabled,
            count(f.id) FILTER (WHERE f.status IN ('NEW', 'IN_CASE')) AS open_flags
     FROM fraud_rules r LEFT JOIN fraud_flags f ON f.rule_code = r.code
     GROUP BY r.code ORDER BY r.code`)));
});

// Admin: switch a rule on/off or change its thresholds (e.g. {"max_speed_kmph": 70})
router.patch('/fraud/rules/:code', requireRoles('ADMIN'), async (req, res) => {
  const code = req.params.code.toUpperCase();
  if (!RULE_VIEWS[code]) throw new HttpError(404, 'Unknown rule');
  const b = schemas.ruleUpdate.parse(req.body);
  const rule = await asUser(identity(req), async (tx) => {
    // || merges the new numbers into the existing threshold JSON
    const row = await tx.one(
      `UPDATE fraud_rules SET enabled = coalesce($2, enabled), threshold = threshold || coalesce($3::jsonb, '{}')
       WHERE code = $1 RETURNING code, name, enabled, threshold`,
      [code, b.enabled ?? null, b.threshold ? JSON.stringify(b.threshold) : null]);
    await audit(tx, { actorId: req.user.id, action: 'RULE_UPDATE', entity: 'fraud_rules', entityId: code,
      details: b, ip: req.ip });
    return row;
  });
  res.json(rule);
});

// Run the full scan now (normally a daily cron job)
router.post('/fraud/scan', async (req, res) => {
  res.json(await runDailyScan({ actorId: req.user.id }));
});

export default router;
