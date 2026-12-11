// Rate limits on login, sign-up and password change. They are off for the rest of the
// suite (it logs in hundreds of times), so this file switches them on for itself.
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../src/config.js';
import { loginLimit, passwordLimit, signupLimit } from '../../src/middleware/rateLimit.js';
import { PASSWORD, api, loginAs } from './helpers.js';

const resetAll = () => [loginLimit, signupLimit, passwordLimit].forEach((l) => l.reset());
beforeAll(() => { config.rateLimitEnabled = true; });
beforeEach(resetAll);
afterAll(() => { config.rateLimitEnabled = false; resetAll(); });

describe('rate limits', () => {
  it('blocks the 11th login attempt for one email within 15 minutes, with Retry-After', async () => {
    const email = `victim-${crypto.randomUUID().slice(0, 8)}@test.example`;
    for (let i = 0; i < 10; i++) expect((await api().post('/auth/login').send({ email, password: 'guess' })).status).toBe(401);
    const blocked = await api().post('/auth/login').send({ email, password: 'guess' });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body.detail).toMatch(/Too many login attempts/);
  });

  it('does not lock out other people on the same network', async () => {
    const user = await loginAs('FARMER');
    for (let i = 0; i < 11; i++) await api().post('/auth/login').send({ email: 'someone-else@test.example', password: 'guess' });
    expect((await api().post('/auth/login').send({ email: user.email, password: PASSWORD })).status).toBe(200);
  });

  it('allows 5 sign-ups an hour from one address', async () => {
    const signup = () => api().post('/auth/signup').send({
      name: 'Rate Test', email: `rl-${crypto.randomUUID().slice(0, 8)}@test.example`,
      password: 'long-enough-1', role: 'BUYER', phone: '+91 98765 43210' });
    for (let i = 0; i < 5; i++) expect((await signup()).status).toBe(201);
    expect((await signup()).status).toBe(429);
  });

  it('limits guessing the current password when changing it', async () => {
    const user = await loginAs('INSPECTOR');
    const attempt = () => api().post('/auth/change-password').set(user.auth)
      .send({ current_password: 'wrong-guess', new_password: 'whatever-123' });
    for (let i = 0; i < 5; i++) expect((await attempt()).status).toBe(403);
    expect((await attempt()).status).toBe(429);
  });
});
