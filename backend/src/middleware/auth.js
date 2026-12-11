// Who is calling, and are they allowed to do this?
import { db } from '../db.js';
import { decodeAccessToken } from '../lib/security.js';
import { HttpError } from './errors.js';

export const ROLES = ['FARMER', 'WAREHOUSE', 'INSPECTOR', 'TRANSPORTER', 'BUYER', 'ANALYST', 'ADMIN'];

/** Reads "Authorization: Bearer <token>", checks it, and puts the user on req.user. */
export async function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Not logged in or session expired');

  let claims;
  try {
    claims = decodeAccessToken(token);
  } catch {
    throw new HttpError(401, 'Not logged in or session expired');
  }
  // Re-check the account on every request, so a deactivated user is locked out at once
  const user = await db.one(
    `SELECT id, name, email, role::text AS role, is_active AND status = 'ACTIVE' AS is_active,
            token_version, must_change_password
     FROM users WHERE id = $1`, [Number(claims.sub)]);
  if (!user || !user.is_active) throw new HttpError(401, 'Not logged in or session expired');
  // Issued before the last password change -> no longer valid
  if ((claims.tv ?? 0) !== user.token_version) throw new HttpError(401, 'Your password was changed. Please log in again.');

  req.user = { id: user.id, name: user.name, email: user.email, role: user.role, must_change_password: user.must_change_password };

  // Someone else chose this password (admin): until it is changed, nothing else is allowed
  if (user.must_change_password && !PASSWORD_CHANGE_ROUTES.has(`${req.method} ${req.originalUrl.split("?")[0]}`)) {
    return res.status(403).json({ detail: 'Choose a new password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED' });
  }
  next();
}

const PASSWORD_CHANGE_ROUTES = new Set(['GET /auth/me', 'POST /auth/change-password']);

/** Only the given roles may continue (ADMIN always may). Use after requireAuth. */
export function requireRoles(...roles) {
  const allowed = new Set([...roles, 'ADMIN']);
  return (req, res, next) => {
    if (!allowed.has(req.user.role)) throw new HttpError(403, `Role ${req.user.role} may not do this`);
    next();
  };
}

/** The identity the database session should act as, for this request. */
export const identity = (req) => ({ role: req.user.role, userId: req.user.id, ip: req.ip });
