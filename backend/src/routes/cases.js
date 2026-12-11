// Investigation cases. Workflow (plan.md section 9):
//   flag NEW --open--> case OPEN --assign--> ASSIGNED --first note by assignee--> INVESTIGATING
//   --decide--> CLOSED:  FRAUD     -> flag CONFIRMED, certificates REVOKED, batches FLAGGED
//                        NOT_FRAUD -> flag DISMISSED
// Every change is recorded automatically by the audit triggers on cases, case_notes,
// fraud_flags, certificates and batches.
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { schemas } from '../schemas.js';
import { batchTimeline } from '../services/batches.js';

const router = Router();
router.use('/cases', requireAuth, requireRoles('ANALYST'));

const CASE_SQL = `
  SELECT c.id, c.status, c.decision, c.opened_at, c.closed_at,
         c.flag_id, f.rule_code, r.name AS rule_name, f.severity, f.score, f.status AS flag_status,
         f.evidence->>'summary' AS summary,
         c.opened_by, ob.name AS opened_by_name, c.assigned_to, at.name AS assigned_to_name
  FROM cases c
  JOIN fraud_flags f ON f.id = c.flag_id
  JOIN fraud_rules r ON r.code = f.rule_code
  JOIN users ob ON ob.id = c.opened_by
  LEFT JOIN users at ON at.id = c.assigned_to`;

/** Lock the case row so two analysts cannot change it at the same moment. */
async function lockCase(tx, caseId) {
  const c = await tx.one('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [caseId]);
  if (!c) throw new HttpError(404, 'Case not found');
  if (c.status === 'CLOSED') throw new HttpError(409, 'This case is closed');
  return c;
}

const isAssigneeOrAdmin = (c, user) => user.role === 'ADMIN' || c.assigned_to === user.id;

// Open a case from a NEW flag (the flag row is locked, so the same flag cannot get two cases)
router.post('/cases', async (req, res) => {
  const b = schemas.caseOpen.parse(req.body);
  const result = await asUser(identity(req), async (tx) => {
    const flag = await tx.one('SELECT id, status FROM fraud_flags WHERE id = $1 FOR UPDATE', [b.flag_id]);
    if (!flag) throw new HttpError(404, 'Flag not found');
    if (flag.status !== 'NEW') {
      throw new HttpError(409, flag.status === 'IN_CASE' ? 'This flag already has a case' : `This flag was already decided (${flag.status})`);
    }
    const { id } = await tx.one(
      `INSERT INTO cases (flag_id, opened_by, assigned_to, status)
       VALUES ($1, $2, $3, $4::case_status) RETURNING id`,
      [flag.id, req.user.id, b.assign_to_me ? req.user.id : null, b.assign_to_me ? 'ASSIGNED' : 'OPEN']);
    await tx.query(`UPDATE fraud_flags SET status = 'IN_CASE' WHERE id = $1`, [flag.id]);
    return tx.one(`${CASE_SQL} WHERE c.id = $1`, [id]);
  });
  res.status(201).json(result);
});

router.get('/cases', async (req, res) => {
  const q = schemas.caseQuery.parse(req.query);
  const statuses = q.status === 'ACTIVE' ? ['OPEN', 'ASSIGNED', 'INVESTIGATING'] : q.status ? [q.status] : null;
  const result = await asUser(identity(req), async (tx) => {
    const where = `WHERE ($1::case_status[] IS NULL OR c.status = ANY($1)) AND (NOT $2 OR c.assigned_to = $3)`;
    const params = [statuses, q.mine === 'true', req.user.id];
    const total = await tx.value(`SELECT count(*) FROM cases c ${where}`, params);
    const items = await tx.all(
      `${CASE_SQL} ${where}
       ORDER BY (c.status = 'CLOSED'), f.severity DESC, f.score DESC, c.id DESC LIMIT $4 OFFSET $5`,
      [...params, q.limit, q.offset]);
    return { total, limit: q.limit, offset: q.offset, items };
  });
  res.json(result);
});

// Who a case can be assigned to (defined before /cases/:id so "analysts" is not read as an id)
router.get('/cases/analysts', async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT id, name, role FROM users WHERE is_active AND role IN ('ANALYST', 'ADMIN') ORDER BY role DESC, name`)));
});

// Everything an analyst needs to investigate: evidence, batches with their journey (suspicious
// events marked), certificates, notes, and the case's history from the audit log
router.get('/cases/:id', async (req, res) => {
  const caseId = schemas.idParam.parse(req.params.id);
  const result = await asUser(identity(req), async (tx) => {
    const c = await tx.one(`${CASE_SQL} WHERE c.id = $1`, [caseId]);
    if (!c) return null;
    const { evidence } = await tx.one('SELECT evidence FROM fraud_flags WHERE id = $1', [c.flag_id]);
    const ids = (key) => (evidence[key] ?? []).map(Number);
    const suspiciousEvents = new Set(ids('event_ids'));
    const suspiciousShipments = new Set(ids('shipment_ids'));

    const batches = [];
    for (const batchId of ids('batch_ids')) {
      const batch = await tx.one(
        `SELECT b.id, b.batch_code, b.crop_type, b.initial_weight_kg, b.harvest_date, b.status,
                f.name AS farm, u.name AS farmer
         FROM batches b JOIN farms f ON f.id = b.farm_id JOIN users u ON u.id = f.farmer_id
         WHERE b.id = $1`, [batchId]);
      if (!batch) continue;
      const timeline = await batchTimeline(tx, batchId);
      batch.timeline = timeline.map((e) => ({
        ...e, suspicious: suspiciousEvents.has(e.id) || suspiciousShipments.has(e.shipment_id),
      }));
      batches.push(batch);
    }

    const certificates = await tx.all(
      `SELECT ce.id, ce.batch_id, b.batch_code, ce.grade, ce.status, ce.cert_hash, ce.issued_at, ce.valid_until,
              u.name AS inspector
       FROM certificates ce JOIN batches b ON b.id = ce.batch_id JOIN users u ON u.id = ce.inspector_id
       WHERE ce.id = ANY($1::bigint[]) OR ce.batch_id = ANY($2::bigint[])
       ORDER BY ce.id`, [ids('certificate_ids'), ids('batch_ids')]);

    const notes = await tx.all(
      `SELECT n.id, n.note, n.created_at, n.author_id, u.name AS author
       FROM case_notes n JOIN users u ON u.id = n.author_id
       WHERE n.case_id = $1 ORDER BY n.created_at, n.id`, [caseId]);

    const history = await tx.all(
      `SELECT a.id, a.created_at, a.action, a.entity_type, a.entity_id, coalesce(u.name, 'system') AS actor,
              a.old_value->>'status' AS old_status, a.new_value->>'status' AS new_status
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE (a.entity_type = 'cases' AND a.entity_id = $1::text)
          OR (a.entity_type = 'case_notes' AND a.new_value->>'case_id' = $1::text)
          OR (a.entity_type = 'fraud_flags' AND a.entity_id = $2::text)
       ORDER BY a.id`, [caseId, c.flag_id]);

    return { ...c, evidence, batches, certificates, notes, history };
  });
  if (!result) throw new HttpError(404, 'Case not found');
  res.json(result);
});

// Assign (or reassign) to an analyst
router.patch('/cases/:id', async (req, res) => {
  const caseId = schemas.idParam.parse(req.params.id);
  const b = schemas.caseAssign.parse(req.body);
  const result = await asUser(identity(req), async (tx) => {
    const c = await lockCase(tx, caseId);
    const assignee = await tx.one(
      `SELECT id FROM users WHERE id = $1 AND is_active AND role IN ('ANALYST', 'ADMIN')`, [b.assigned_to]);
    if (!assignee) throw new HttpError(422, 'Cases can only be assigned to an active analyst');
    await tx.query(
      `UPDATE cases SET assigned_to = $2, status = CASE WHEN status = 'OPEN' THEN 'ASSIGNED'::case_status ELSE status END
       WHERE id = $1`, [c.id, assignee.id]);
    return tx.one(`${CASE_SQL} WHERE c.id = $1`, [c.id]);
  });
  res.json(result);
});

// Add a note. The assignee's first note moves the case to INVESTIGATING.
router.post('/cases/:id/notes', async (req, res) => {
  const caseId = schemas.idParam.parse(req.params.id);
  const b = schemas.caseNote.parse(req.body);
  const note = await asUser(identity(req), async (tx) => {
    const c = await lockCase(tx, caseId);
    const row = await tx.one(
      `INSERT INTO case_notes (case_id, author_id, note) VALUES ($1, $2, $3)
       RETURNING id, case_id, note, created_at`, [c.id, req.user.id, b.note]);
    if (c.status === 'ASSIGNED' && c.assigned_to === req.user.id) {
      await tx.query(`UPDATE cases SET status = 'INVESTIGATING' WHERE id = $1`, [c.id]);
    }
    return { ...row, author: req.user.name };
  });
  res.status(201).json(note);
});

// Close the case with a decision (assigned analyst or admin only)
router.post('/cases/:id/decision', async (req, res) => {
  const caseId = schemas.idParam.parse(req.params.id);
  const b = schemas.caseDecision.parse(req.body);
  const result = await asUser(identity(req), async (tx) => {
    const c = await lockCase(tx, caseId);
    if (c.status === 'OPEN') throw new HttpError(409, 'Assign the case before deciding it');
    if (!isAssigneeOrAdmin(c, req.user)) throw new HttpError(403, 'Only the assigned analyst (or an admin) can decide this case');

    const { evidence } = await tx.one('SELECT evidence FROM fraud_flags WHERE id = $1 FOR UPDATE', [c.flag_id]);
    const evidenceCerts = (evidence.certificate_ids ?? []).map(Number);
    let revoked = [];
    let flaggedBatches = [];

    if (b.decision === 'FRAUD') {
      const toRevoke = b.revoke_certificate_ids ?? evidenceCerts;
      const outside = toRevoke.filter((id) => !evidenceCerts.includes(id));
      if (outside.length) throw new HttpError(422, `Certificates ${outside.join(', ')} are not part of this case's evidence`);
      // REVOKED: the public verify page now answers INVALID for these certificates
      revoked = (await tx.all(
        `UPDATE certificates SET status = 'REVOKED' WHERE id = ANY($1::bigint[]) AND status <> 'REVOKED' RETURNING id`,
        [toRevoke])).map((r) => r.id);
      flaggedBatches = (await tx.all(
        `UPDATE batches SET status = 'FLAGGED' WHERE id = ANY($1::bigint[]) AND status <> 'FLAGGED' RETURNING id`,
        [(evidence.batch_ids ?? []).map(Number)])).map((r) => r.id);
    } else if (b.revoke_certificate_ids?.length) {
      throw new HttpError(422, 'Certificates are only revoked when the decision is FRAUD');
    }

    await tx.query(
      `INSERT INTO case_notes (case_id, author_id, note) VALUES ($1, $2, $3)`,
      [c.id, req.user.id, `Decision ${b.decision}: ${b.note}`]);
    await tx.query(
      `UPDATE cases SET status = 'CLOSED', decision = $2::case_decision, closed_at = now() WHERE id = $1`,
      [c.id, b.decision]);
    await tx.query(`UPDATE fraud_flags SET status = $2::flag_status WHERE id = $1`,
      [c.flag_id, b.decision === 'FRAUD' ? 'CONFIRMED' : 'DISMISSED']);

    return {
      ...(await tx.one(`${CASE_SQL} WHERE c.id = $1`, [c.id])),
      revoked_certificate_ids: revoked, flagged_batch_ids: flaggedBatches,
    };
  });
  res.json(result);
});

export default router;
