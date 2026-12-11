// Changing your own password, first-login change for admin-created accounts, admin reset.
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PASSWORD, api, loginAs, sql } from './helpers.js';

const NEW_PW = 'brand-new-pass-42';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const login = (email, password) => api().post('/auth/login').send({ email, password });
const change = (auth, current, next) => api().post('/auth/change-password').set(auth)
  .send({ current_password: current, new_password: next });

describe('change my password', () => {
  it('needs the current password, returns a new token, and ends other sessions', async () => {
    const me = await loginAs('INSPECTOR');
    const other = await login(me.email, PASSWORD); // a second session (another device)

    expect((await change(me.auth, 'not-my-password', NEW_PW)).status).toBe(403);

    const res = await change(me.auth, PASSWORD, NEW_PW);
    expect(res.status).toBe(200);
    expect((await api().get('/auth/me').set(bearer(res.body.access_token))).status).toBe(200);

    // Both older tokens are now refused
    expect((await api().get('/auth/me').set(me.auth)).status).toBe(401);
    expect((await api().get('/auth/me').set(bearer(other.body.access_token))).status).toBe(401);

    expect((await login(me.email, PASSWORD)).status).toBe(401);
    expect((await login(me.email, NEW_PW)).status).toBe(200);

    const actions = await sql.all(`SELECT action FROM audit_logs WHERE entity_id = $1 AND action LIKE 'PASSWORD%' ORDER BY id`, [String(me.id)]);
    expect(actions.map((a) => a.action)).toEqual(['PASSWORD_CHANGE_FAILED', 'PASSWORD_CHANGED']);
  });

  it('refuses a too-short password or the same password again', async () => {
    const me = await loginAs('BUYER');
    expect((await change(me.auth, PASSWORD, 'short')).status).toBe(422);
    expect((await change(me.auth, PASSWORD, PASSWORD)).status).toBe(422);
  });

  it('never stores or logs the password', async () => {
    const me = await loginAs('FARMER');
    await change(me.auth, PASSWORD, NEW_PW);
    const hash = await sql.value('SELECT password_hash FROM users WHERE id = $1', [me.id]);
    expect(hash).toMatch(/^\$2[aby]\$/);
    const leaked = await sql.value(`SELECT count(*) FROM audit_logs WHERE entity_id = $1
      AND (coalesce(new_value::text, '') LIKE '%' || $2 || '%' OR coalesce(new_value::text, '') LIKE '%password_hash%')`, [String(me.id), NEW_PW]);
    expect(leaked).toBe(0);
  });
});

describe('admin-created accounts', () => {
  it('must change the password at first login before doing anything else', async () => {
    const admin = await loginAs('ADMIN');
    const email = `new-inspector-${crypto.randomUUID().slice(0, 8)}@test.example`;
    const created = await api().post('/admin/users').set(admin.auth)
      .send({ name: 'New Inspector', email, password: 'admin-chose-this', role: 'INSPECTOR' });
    expect(created.body.must_change_password).toBe(true);

    const first = await login(email, 'admin-chose-this');
    expect(first.status).toBe(200);
    expect(first.body.user.must_change_password).toBe(true);
    const auth = bearer(first.body.access_token);

    const blocked = await api().get('/certificates?mine=true').set(auth);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await api().get('/auth/me').set(auth)).status).toBe(200);

    const res = await change(auth, 'admin-chose-this', NEW_PW);
    expect(res.body.user.must_change_password).toBe(false);
    expect((await api().get('/certificates?mine=true').set(bearer(res.body.access_token))).status).toBe(200);
  });
});

describe('admin reset', () => {
  it('sets a temporary password, ends the old sessions and forces a change', async () => {
    const admin = await loginAs('ADMIN');
    const user = await loginAs('WAREHOUSE');
    const res = await api().post(`/admin/users/${user.id}/reset-password`).set(admin.auth)
      .send({ temporary_password: 'temporary-123' });
    expect(res.status).toBe(200);

    expect((await api().get('/auth/me').set(user.auth)).status).toBe(401);
    const again = await login(user.email, 'temporary-123');
    expect(again.body.user.must_change_password).toBe(true);
    expect(await sql.value(`SELECT count(*) FROM audit_logs WHERE action = 'PASSWORD_RESET' AND entity_id = $1 AND actor_id = $2`,
      [String(user.id), admin.id])).toBe(1);
  });

  it('only an admin can reset, and not their own password', async () => {
    const admin = await loginAs('ADMIN');
    const analyst = await loginAs('ANALYST');
    const body = { temporary_password: 'temporary-123' };
    expect((await api().post(`/admin/users/${admin.id}/reset-password`).set(analyst.auth).send(body)).status).toBe(403);
    expect((await api().post(`/admin/users/${admin.id}/reset-password`).set(admin.auth).send(body)).status).toBe(422);
  });
});
