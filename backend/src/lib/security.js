// Passwords (bcrypt) and login tokens (JWT).
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

const BCRYPT_ROUNDS = 10; // 2^10 hashing rounds: slow for attackers, ~0.1 s for a login
// Compared against when the email does not exist, so a wrong email takes as long
// as a wrong password (an attacker cannot tell which emails are registered).
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

export const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_ROUNDS);

export async function verifyPassword(plain, hash) {
  const ok = await bcrypt.compare(plain, hash || DUMMY_HASH);
  return Boolean(hash) && ok;
}

// The token says who you are (sub), your role, and which password "version" it belongs
// to (tv). It is signed, so it cannot be edited. A password change bumps the version,
// which makes every older token invalid.
export function createAccessToken(userId, role, tokenVersion = 0) {
  return jwt.sign({ role, tv: tokenVersion }, config.jwtSecret, {
    subject: String(userId),
    expiresIn: config.jwtExpiresIn,
    algorithm: 'HS256',
  });
}

export function decodeAccessToken(token) {
  return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
}
