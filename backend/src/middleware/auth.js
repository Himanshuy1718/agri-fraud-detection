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

  let userId;
  try {
    userId = Number(decodeAccessToken(token).sub);
  } catch {
    throw new HttpError(401, 'Not logged in or session expired');
  }
  // Re-check the account on every request, so a deactivated user is locked out at once
  const user = await db.one(
    'SELECT id, name, email, role::text AS role, is_active FROM users WHERE id = $1', [userId]);
  if (!user || !user.is_active) throw new HttpError(401, 'Not logged in or session expired');

  req.user = { id: user.id, name: user.name, email: user.email, role: user.role };
  next();
}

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
