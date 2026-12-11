// Health, login, tokens and role checks.
import { describe, expect, it } from 'vitest';
import { PASSWORD, api, loginAs, sql } from './helpers.js';

describe('health', () => {
  it('reports ok with the database up', async () => {
    const res = await api().get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
  });
});

describe('auth', () => {
  it('returns a token, and /auth/me works with it', async () => {
    const farmer = await loginAs('FARMER');
    const res = await api().get('/auth/me').set(farmer.auth);
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('FARMER');
  });

  it('rejects a wrong password and records it in the audit log', async () => {
    const farmer = await loginAs('FARMER');
    const res = await api().post('/auth/login').send({ email: farmer.email, password: 'wrong-pass' });
    expect(res.status).toBe(401);
    expect(await sql.value(`SELECT count(*) FROM audit_logs WHERE action = 'LOGIN_FAILED' AND new_value->>'email' = $1`,
      [farmer.email])).toBe(1);
  });

  it('gives the same answer for an unknown email (no account guessing)', async () => {
    const res = await api().post('/auth/login').send({ email: 'nobody@test.example', password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.detail).toBe('Wrong email or password');
  });

  it('requires login for protected endpoints', async () => {
    expect((await api().get('/batches')).status).toBe(401);
  });

  it('rejects a tampered token', async () => {
    const farmer = await loginAs('FARMER');
    const token = farmer.auth.Authorization;
    const bad = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    expect((await api().get('/auth/me').set('Authorization', bad)).status).toBe(401);
  });

  it('forbids the wrong role (403)', async () => {
    const buyer = await loginAs('BUYER');
    const res = await api().post('/batches').set(buyer.auth)
      .send({ farm_id: 1, crop_type: 'onion', initial_weight_kg: 10, harvest_date: '2026-01-01' });
    expect(res.status).toBe(403);
  });

  it('locks out a deactivated user immediately', async () => {
    const farmer = await loginAs('FARMER');
    await sql.query('UPDATE users SET is_active = false WHERE id = $1', [farmer.id]);
    expect((await api().get('/auth/me').set(farmer.auth)).status).toBe(401);
  });

  it('rejects invalid input with 422', async () => {
    const res = await api().post('/auth/login').send({ email: 'not-an-email', password: 'x' });
    expect(res.status).toBe(422);
  });
});
