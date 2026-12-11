// Admin: manage users and places (warehouses, markets).
import { Router } from 'express';
import { z } from 'zod';
import { asUser, audit } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { hashPassword } from '../lib/security.js';
import { schemas } from '../schemas.js';

const router = Router();
router.use('/admin', requireAuth, requireRoles('ADMIN'));

router.get('/admin/users', async (req, res) => {
  const role = req.query.role || null;
  const status = req.query.status || null;
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT u.id, u.name, u.email, u.role, u.is_active, u.status, u.phone, u.signup_note,
            u.must_change_password, u.password_changed_at,
            u.created_at, u.reviewed_at, u.review_note, r.name AS reviewed_by_name
     FROM users u LEFT JOIN users r ON r.id = u.reviewed_by
     WHERE ($1::user_role IS NULL OR u.role = $1::user_role)
       AND ($2::account_status IS NULL OR u.status = $2::account_status)
     ORDER BY (u.status = 'PENDING') DESC, u.id`, [role, status])));
});

// Approve or reject a self sign-up. The row is locked so two admins cannot decide at once.
router.post('/admin/users/:id/review', async (req, res) => {
  const userId = schemas.idParam.parse(req.params.id);
  const { decision, note } = schemas.userReview.parse(req.body);
  const row = await asUser(identity(req), async (tx) => {
    const u = await tx.one('SELECT id, status FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!u) throw new HttpError(404, 'User not found');
    if (u.status !== 'PENDING') throw new HttpError(409, `This account is already ${u.status.toLowerCase()}`);
    return tx.one(
      `UPDATE users SET status = $2::account_status, reviewed_by = $3, reviewed_at = now(), review_note = $4
       WHERE id = $1 RETURNING id, name, email, role, status, reviewed_at, review_note`,
      [userId, decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', req.user.id, note || null]);
  });
  res.json(row);
});

router.post('/admin/users', async (req, res) => {
  const body = schemas.userCreate.parse(req.body);
  const pw = await hashPassword(body.password);
  const user = await asUser(identity(req), (tx) => tx.one(
    // The admin chose this password, so the user must replace it at first login
    `INSERT INTO users (name, email, password_hash, role, must_change_password) VALUES ($1, $2, $3, $4::user_role, TRUE)
     RETURNING id, name, email, role, is_active, must_change_password`, [body.name, body.email, pw, body.role]));
  res.status(201).json(user);
});

router.patch('/admin/users/:id/active', async (req, res) => {
  const userId = schemas.idParam.parse(req.params.id);
  const { active } = z.object({ active: z.boolean() }).parse(req.body);
  const row = await asUser(identity(req), (tx) => tx.one(
    'UPDATE users SET is_active = $1 WHERE id = $2 RETURNING id, email, is_active', [active, userId]));
  if (!row) throw new HttpError(404, 'User not found');
  res.json(row);
});

// Forgotten password: the admin sets a temporary one. The user must change it at the next
// login, and every session they had ends. The admin never sees the old password (bcrypt).
router.post('/admin/users/:id/reset-password', async (req, res) => {
  const userId = schemas.idParam.parse(req.params.id);
  const { temporary_password: temp } = schemas.passwordReset.parse(req.body);
  if (userId === req.user.id) throw new HttpError(422, 'Use "Change password" for your own account');
  const pw = await hashPassword(temp);
  const row = await asUser(identity(req), async (tx) => {
    const u = await tx.one(
      `UPDATE users SET password_hash = $2, must_change_password = TRUE,
              token_version = token_version + 1, password_changed_at = now()
       WHERE id = $1 RETURNING id, email, must_change_password`, [userId, pw]);
    if (!u) throw new HttpError(404, 'User not found');
    await audit(tx, { actorId: req.user.id, action: 'PASSWORD_RESET', entity: 'users', entityId: userId, ip: req.ip });
    return u;
  });
  res.json({ ...row, message: 'Temporary password set. Give it to the person privately; they must change it when they log in.' });
});

router.post('/admin/locations', async (req, res) => {
  const b = schemas.locationCreate.parse(req.body);
  const loc = await asUser(identity(req), (tx) => tx.one(
    `INSERT INTO locations (name, type, lat, lon, managed_by) VALUES ($1, $2::location_type, $3, $4, $5)
     RETURNING id, name, type, lat, lon, managed_by`, [b.name, b.type, b.lat, b.lon, b.managed_by ?? null]));
  res.status(201).json(loc);
});

export default router;
