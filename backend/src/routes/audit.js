// Audit log viewer (admin): search the tamper-evident log and check that its hash chain is intact.
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { schemas } from '../schemas.js';

const router = Router();
router.use('/audit', requireAuth, requireRoles('ADMIN'));

// Newest first. Filters: entity_type (table), entity_id, action, actor_id, from / to (ISO time).
router.get('/audit', async (req, res) => {
  const q = schemas.auditQuery.parse(req.query);
  const result = await asUser(identity(req), async (tx) => {
    const where = `
      WHERE ($1::text IS NULL OR a.entity_type = $1)
        AND ($2::text IS NULL OR a.entity_id = $2)
        AND ($3::text IS NULL OR a.action = $3)
        AND ($4::bigint IS NULL OR a.actor_id = $4)
        AND ($5::timestamptz IS NULL OR a.created_at >= $5)
        AND ($6::timestamptz IS NULL OR a.created_at < $6)`;
    const params = [q.entity_type ?? null, q.entity_id ?? null, q.action ?? null, q.actor_id ?? null,
      q.from ?? null, q.to ?? null];
    const total = await tx.value(`SELECT count(*) FROM audit_logs a ${where}`, params);
    const items = await tx.all(
      `SELECT a.id, a.created_at, a.action, a.entity_type, a.entity_id,
              a.actor_id, u.name AS actor, u.role AS actor_role, host(a.ip) AS ip,
              a.old_value, a.new_value, a.prev_hash, a.row_hash
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       ${where} ORDER BY a.id DESC LIMIT $7 OFFSET $8`,
      [...params, q.limit, q.offset]);
    return { total, limit: q.limit, offset: q.offset, items };
  });
  res.json(result);
});

// Recompute every row's SHA-256 hash in order. If anyone edited or deleted a row directly in
// the database, the chain breaks and first_broken_id says where.
router.get('/audit/verify', async (req, res) => {
  const result = await asUser(identity(req), (tx) => tx.one('SELECT * FROM audit_verify_chain()'));
  res.json({
    ...result,
    message: result.is_valid
      ? `Audit log intact: all ${result.rows_checked} rows match their hashes`
      : `Audit log TAMPERED: the chain breaks at row ${result.first_broken_id}`,
  });
});

// Counts per action and table, for an overview card
router.get('/audit/summary', async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT entity_type, action, count(*) AS count, max(created_at) AS last_at
     FROM audit_logs GROUP BY entity_type, action ORDER BY count DESC`)));
});

export default router;
