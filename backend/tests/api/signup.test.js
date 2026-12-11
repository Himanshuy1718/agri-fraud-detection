// Self sign-up for farmers and buyers, and the admin's approval.
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { api, loginAs, sql } from './helpers.js';

const PW = 'my-signup-pass-1';
const newSignup = (over = {}) => ({
  name: 'Meena Test',
  email: `signup-${crypto.randomUUID().slice(0, 10)}@test.example`,
  password: PW,
  role: 'FARMER',
  phone: '+91 98765 43210',
  note: 'Onion farmer, 3 ha',
  ...over,
});
const login = (email, password = PW) => api().post('/auth/login').send({ email, password });

describe('self sign-up', () => {
  it('creates a PENDING account that cannot log in yet, and audits it', async () => {
    const body = newSignup();
    const res = await api().post('/auth/signup').send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'PENDING', role: 'FARMER' });
    expect(res.body.password_hash).toBeUndefined();

    const blocked = await login(body.email);
    expect(blocked.status).toBe(403);
    expect(blocked.body.detail).toMatch(/waiting for admin approval/);
    expect(await sql.value(`SELECT count(*) FROM audit_logs WHERE action = 'SIGNUP' AND entity_id = $1`,
      [String(res.body.id)])).toBe(1);
  });

  it('does not reveal the account state to someone without the password', async () => {
    const body = newSignup();
    await api().post('/auth/signup').send(body);
    const res = await login(body.email, 'wrong-password');
    expect(res.status).toBe(401);
    expect(res.body.detail).toBe('Wrong email or password');
  });

  it('only allows farmers and buyers', async () => {
    for (const role of ['INSPECTOR', 'ANALYST', 'ADMIN']) {
      const res = await api().post('/auth/signup').send(newSignup({ role }));
      expect(res.status).toBe(422);
    }
    expect((await api().post('/auth/signup').send(newSignup({ role: 'BUYER' }))).status).toBe(201);
  });

  it('rejects a duplicate email (case-insensitive) and bad input', async () => {
    const body = newSignup();
    expect((await api().post('/auth/signup').send(body)).status).toBe(201);
    const dup = await api().post('/auth/signup').send({ ...body, email: body.email.toUpperCase() });
    expect(dup.status).toBe(409);
    expect((await api().post('/auth/signup').send(newSignup({ phone: '123' }))).status).toBe(422);
    expect((await api().post('/auth/signup').send(newSignup({ password: 'short' }))).status).toBe(422);
  });

  it('the database refuses a pending inspector even without the API', async () => {
    await expect(sql.query(
      `INSERT INTO users (name, email, password_hash, role, status) VALUES ('x', $1, 'h', 'INSPECTOR', 'PENDING')`,
      [`db-${crypto.randomUUID().slice(0, 8)}@test.example`])).rejects.toThrow(/users_selfsignup_roles_ck/);
  });
});

describe('admin review', () => {
  it('approve lets the user log in; a second decision is refused', async () => {
    const admin = await loginAs('ADMIN');
    const body = newSignup();
    const { id } = (await api().post('/auth/signup').send(body)).body;

    const pending = await api().get('/admin/users?status=PENDING').set(admin.auth);
    expect(pending.body.some((u) => u.id === id && u.phone === body.phone && u.signup_note === body.note)).toBe(true);

    const ok = await api().post(`/admin/users/${id}/review`).set(admin.auth).send({ decision: 'APPROVE' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('ACTIVE');
    expect((await login(body.email)).status).toBe(200);

    const again = await api().post(`/admin/users/${id}/review`).set(admin.auth).send({ decision: 'REJECT', note: 'changed my mind' });
    expect(again.status).toBe(409);
  });

  it('reject needs a reason, and the user sees it when logging in', async () => {
    const admin = await loginAs('ADMIN');
    const body = newSignup({ role: 'BUYER' });
    const { id } = (await api().post('/auth/signup').send(body)).body;

    expect((await api().post(`/admin/users/${id}/review`).set(admin.auth).send({ decision: 'REJECT' })).status).toBe(422);
    const res = await api().post(`/admin/users/${id}/review`).set(admin.auth)
      .send({ decision: 'REJECT', note: 'Licence number not found' });
    expect(res.body).toMatchObject({ status: 'REJECTED', review_note: 'Licence number not found' });

    const blocked = await login(body.email);
    expect(blocked.status).toBe(403);
    expect(blocked.body.detail).toMatch(/not approved: Licence number not found/);
  });

  it('only an admin can review', async () => {
    const analyst = await loginAs('ANALYST');
    const { id } = (await api().post('/auth/signup').send(newSignup())).body;
    const res = await api().post(`/admin/users/${id}/review`).set(analyst.auth).send({ decision: 'APPROVE' });
    expect(res.status).toBe(403);
  });
});
