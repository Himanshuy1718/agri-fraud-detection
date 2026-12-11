// Admin: manage users and places (warehouses, markets).
import { Router } from 'express';
import { z } from 'zod';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { hashPassword } from '../lib/security.js';
import { schemas } from '../schemas.js';

const router = Router();
router.use('/admin', requireAuth, requireRoles('ADMIN'));

router.get('/admin/users', async (req, res) => {
  const role = req.query.role ?? null;
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT id, name, email, role, is_active, created_at FROM users
     WHERE ($1::user_role IS NULL OR role = $1::user_role) ORDER BY id`, [role])));
});

router.post('/admin/users', async (req, res) => {
  const body = schemas.userCreate.parse(req.body);
  const pw = await hashPassword(body.password);
  const user = await asUser(identity(req), (tx) => tx.one(
    `INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4::user_role)
     RETURNING id, name, email, role, is_active`, [body.name, body.email, pw, body.role]));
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

router.post('/admin/locations', async (req, res) => {
  const b = schemas.locationCreate.parse(req.body);
  const loc = await asUser(identity(req), (tx) => tx.one(
    `INSERT INTO locations (name, type, lat, lon, managed_by) VALUES ($1, $2::location_type, $3, $4, $5)
     RETURNING id, name, type, lat, lon, managed_by`, [b.name, b.type, b.lat, b.lon, b.managed_by ?? null]));
  res.status(201).json(loc);
});

export default router;
