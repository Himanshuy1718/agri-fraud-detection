// API-test helpers: the app (no real port needed) and brand-new logged-in users.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll } from 'vitest';
import { createApp } from '../../src/app.js';
import { db, pool } from '../../src/db.js';

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = 'test-password-123';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4); // few rounds: fast tests

afterAll(() => pool.end());

/** Run SQL directly as the database owner (for setup and checks). */
export const sql = db;

/** loginAs('FARMER') -> { id, email, auth } where auth is the Authorization header. */
export async function loginAs(role) {
  const email = `${role.toLowerCase()}-${crypto.randomUUID().slice(0, 10)}@test.example`;
  const { id } = await db.one('INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
    [`Test ${role}`, email, PASSWORD_HASH, role]);
  const res = await api().post('/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id, email, auth: { Authorization: `Bearer ${res.body.access_token}` } };
}
