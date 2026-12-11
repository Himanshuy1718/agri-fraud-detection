// The audit log: automatic triggers, append-only, hash-chain tamper detection.
import { describe, expect, it } from 'vitest';
import { makeLocation, makeUser, useTransaction } from './helpers.js';

const t = useTransaction();
const auditRow = (cols, entity, entityId, extra = '') =>
  t.db.one(`SELECT ${cols} FROM audit_logs WHERE entity_type = $1 AND entity_id = $2 ${extra}`, [entity, String(entityId)]);

describe('audit log', () => {
  it('records inserts automatically', async () => {
    const loc = await makeLocation(t.db);
    expect(await auditRow(`action, new_value->>'name' AS name`, 'locations', loc))
      .toEqual({ action: 'INSERT', name: 'Test FARM' });
  });

  it('takes the actor from the session setting', async () => {
    await t.db.query(`SELECT set_config('app.current_user_id', '777', true)`);
    const loc = await makeLocation(t.db);
    expect((await auditRow('actor_id', 'locations', loc)).actor_id).toBe(777);
  });

  it('records old and new values on update', async () => {
    const loc = await makeLocation(t.db);
    await t.db.query(`UPDATE locations SET name = 'Renamed' WHERE id = $1`, [loc]);
    expect(await auditRow(`old_value->>'name' AS old, new_value->>'name' AS new`, 'locations', loc, `AND action = 'UPDATE'`))
      .toEqual({ old: 'Test FARM', new: 'Renamed' });
  });

  it('never logs password hashes', async () => {
    const user = await makeUser(t.db, 'BUYER');
    expect(await auditRow(`new_value ? 'password_hash' AS has_pw, new_value ? 'email' AS has_email`, 'users', user))
      .toEqual({ has_pw: false, has_email: true });
  });

  it('rejects UPDATE of audit rows', async () => {
    await makeLocation(t.db);
    await expect(t.db.query(`UPDATE audit_logs SET action = 'FORGED' WHERE id = (SELECT max(id) FROM audit_logs)`))
      .rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/append-only/) });
  });

  it('rejects DELETE of audit rows', async () => {
    await makeLocation(t.db);
    await expect(t.db.query('DELETE FROM audit_logs WHERE id = (SELECT max(id) FROM audit_logs)'))
      .rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/append-only/) });
  });

  it('has a valid hash chain after normal writes', async () => {
    await makeLocation(t.db);
    await makeLocation(t.db);
    expect(await t.db.value('SELECT is_valid FROM audit_verify_chain()')).toBe(true);
  });

  it('detects tampering even by someone who disables the protection', async () => {
    await makeLocation(t.db);
    await makeLocation(t.db);
    const victim = await t.db.value('SELECT max(id) - 1 FROM audit_logs');
    // Simulate a malicious DBA: switch off the trigger and edit history (rolled back after the test)
    await t.db.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete');
    await t.db.query(`UPDATE audit_logs SET new_value = '{"name": "forged"}' WHERE id = $1`, [victim]);
    expect(await t.db.one('SELECT is_valid, first_broken_id FROM audit_verify_chain()'))
      .toEqual({ is_valid: false, first_broken_id: victim });
  });

  it('does not let the app role write audit rows directly', async () => {
    await t.db.query('SET LOCAL ROLE app_user');
    await expect(t.db.query(`INSERT INTO audit_logs (action, entity_type, prev_hash, row_hash)
                             VALUES ('FAKE', 'x', repeat('0', 64), repeat('0', 64))`))
      .rejects.toMatchObject({ code: '42501' });
  });
});
