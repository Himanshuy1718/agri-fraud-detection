// Login and "who am I".
import { Router } from 'express';
import { asUser, audit } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { createAccessToken, verifyPassword } from '../lib/security.js';
import { schemas } from '../schemas.js';

const router = Router();

router.post('/auth/login', async (req, res) => {
  const { email, password } = schemas.login.parse(req.body);

  // Role NONE: before login, row-level security shows no protected rows
  const result = await asUser({ role: 'NONE', ip: req.ip }, async (tx) => {
    const user = await tx.one(
      `SELECT id, name, email, role::text AS role, password_hash, is_active
       FROM users WHERE lower(email) = lower($1)`, [email]);
    // verifyPassword runs even for unknown emails, so the response time reveals nothing
    const ok = await verifyPassword(password, user?.password_hash);

    if (!user || !ok || !user.is_active) {
      // Record the failed attempt; the transaction still COMMITs so the record is kept
      await audit(tx, { actorId: user?.id, action: 'LOGIN_FAILED', entity: 'users',
        entityId: user?.id, details: { email }, ip: req.ip });
      return null;
    }
    await audit(tx, { actorId: user.id, action: 'LOGIN', entity: 'users', entityId: user.id, ip: req.ip });
    return user;
  });

  if (!result) throw new HttpError(401, 'Wrong email or password');
  res.json({
    access_token: createAccessToken(result.id, result.role),
    token_type: 'bearer',
    user: { id: result.id, name: result.name, email: result.email, role: result.role },
  });
});

router.get('/auth/me', requireAuth, (req, res) => {
  res.json(req.user);
});

export default router;
