// Login and "who am I".
import { Router } from 'express';
import { asUser, audit } from '../db.js';
import { identity, requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { loginLimit, passwordLimit, signupLimit } from '../middleware/rateLimit.js';
import { createAccessToken, hashPassword, verifyPassword } from '../lib/security.js';
import { schemas } from '../schemas.js';

const router = Router();

router.post('/auth/login', loginLimit, async (req, res) => {
  const { email, password } = schemas.login.parse(req.body);

  // Role NONE: before login, row-level security shows no protected rows
  const result = await asUser({ role: 'NONE', ip: req.ip }, async (tx) => {
    const user = await tx.one(
      `SELECT id, name, email, role::text AS role, password_hash, is_active, status::text AS status, review_note,
              token_version, must_change_password
       FROM users WHERE lower(email) = lower($1)`, [email]);
    // verifyPassword runs even for unknown emails, so the response time reveals nothing
    const ok = await verifyPassword(password, user?.password_hash);

    if (!user || !ok || !user.is_active || user.status !== 'ACTIVE') {
      // Record the failed attempt; the transaction still COMMITs so the record is kept
      await audit(tx, { actorId: user?.id, action: 'LOGIN_FAILED', entity: 'users',
        entityId: user?.id, details: { email, reason: !user || !ok ? 'bad credentials' : user.status }, ip: req.ip });
      // The account's state is only revealed to someone who knows the password
      return ok && user ? { blocked: user } : null;
    }
    await audit(tx, { actorId: user.id, action: 'LOGIN', entity: 'users', entityId: user.id, ip: req.ip });
    return user;
  });

  if (!result) throw new HttpError(401, 'Wrong email or password');
  if (result.blocked) {
    const u = result.blocked;
    if (u.status === 'PENDING') throw new HttpError(403, 'Your account is waiting for admin approval. You can log in once it is approved.');
    if (u.status === 'REJECTED') throw new HttpError(403, `Your sign-up was not approved${u.review_note ? `: ${u.review_note}` : '.'}`);
    throw new HttpError(403, 'This account has been deactivated. Contact the administrator.');
  }
  res.json({
    access_token: createAccessToken(result.id, result.role, result.token_version),
    token_type: 'bearer',
    user: { id: result.id, name: result.name, email: result.email, role: result.role,
      must_change_password: result.must_change_password },
  });
});

// Farmers and buyers request an account; it stays PENDING until an admin approves it
router.post('/auth/signup', signupLimit, async (req, res) => {
  const b = schemas.signup.parse(req.body);
  const pw = await hashPassword(b.password);
  const user = await asUser({ role: 'NONE', ip: req.ip }, async (tx) => {
    const taken = await tx.one('SELECT 1 FROM users WHERE lower(email) = lower($1)', [b.email]);
    if (taken) throw new HttpError(409, 'An account with this email already exists');
    const u = await tx.one(
      `INSERT INTO users (name, email, password_hash, role, status, phone, signup_note)
       VALUES ($1, $2, $3, $4::user_role, 'PENDING', $5, $6)
       RETURNING id, name, email, role::text AS role, status::text AS status`,
      [b.name, b.email, pw, b.role, b.phone, b.note || null]);
    await audit(tx, { actorId: u.id, action: 'SIGNUP', entity: 'users', entityId: u.id,
      details: { role: u.role }, ip: req.ip });
    return u;
  });
  res.status(201).json({
    ...user,
    message: 'Request received. An administrator will check your details; you can log in once your account is approved.',
  });
});

router.get('/auth/me', requireAuth, (req, res) => {
  res.json(req.user);
});

// Any logged-in user changes their own password. The current password is required, so
// someone at an unlocked screen cannot take over the account. All other sessions end.
router.post('/auth/change-password', requireAuth, passwordLimit, async (req, res) => {
  const { current_password: current, new_password: next } = schemas.passwordChange.parse(req.body);
  const user = await asUser(identity(req), async (tx) => {
    // FOR UPDATE: two changes at the same moment cannot both win
    const u = await tx.one('SELECT id, password_hash FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
    if (!(await verifyPassword(current, u.password_hash))) {
      await audit(tx, { actorId: u.id, action: 'PASSWORD_CHANGE_FAILED', entity: 'users', entityId: u.id, ip: req.ip });
      return null;
    }
    if (await verifyPassword(next, u.password_hash)) throw new HttpError(422, 'The new password must be different from the current one');
    const row = await tx.one(
      `UPDATE users SET password_hash = $2, must_change_password = FALSE,
              token_version = token_version + 1, password_changed_at = now()
       WHERE id = $1 RETURNING id, name, email, role::text AS role, token_version`, [u.id, await hashPassword(next)]);
    await audit(tx, { actorId: u.id, action: 'PASSWORD_CHANGED', entity: 'users', entityId: u.id, ip: req.ip });
    return row;
  });
  // 403, not 401: the session is fine, the password typed was wrong (a 401 would log the user out)
  if (!user) throw new HttpError(403, 'Your current password is not correct');
  // The old token is now invalid, so hand back a fresh one for this session
  res.json({
    access_token: createAccessToken(user.id, user.role, user.token_version),
    token_type: 'bearer',
    user: { id: user.id, name: user.name, email: user.email, role: user.role, must_change_password: false },
    message: 'Password changed. You have been logged out everywhere else.',
  });
});

export default router;
