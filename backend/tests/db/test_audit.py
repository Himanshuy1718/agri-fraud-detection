"""The audit log: automatic triggers, append-only, hash chain tamper detection."""

import psycopg
import pytest

from tests.db.helpers import make_location, make_user


def test_insert_is_audited_automatically(cur):
    loc_id = make_location(cur)
    cur.execute("SELECT action, new_value->>'name' FROM audit_logs "
                "WHERE entity_type = 'locations' AND entity_id = %s", (str(loc_id),))
    assert cur.fetchone() == ("INSERT", "Test FARM")


def test_actor_comes_from_session_setting(cur):
    cur.execute("SELECT set_config('app.current_user_id', '777', true)")
    loc_id = make_location(cur)
    cur.execute("SELECT actor_id FROM audit_logs WHERE entity_type = 'locations' "
                "AND entity_id = %s", (str(loc_id),))
    assert cur.fetchone()[0] == 777


def test_update_records_old_and_new_values(cur):
    loc_id = make_location(cur)
    cur.execute("UPDATE locations SET name = 'Renamed' WHERE id = %s", (loc_id,))
    cur.execute("SELECT old_value->>'name', new_value->>'name' FROM audit_logs "
                "WHERE entity_type = 'locations' AND entity_id = %s AND action = 'UPDATE'",
                (str(loc_id),))
    assert cur.fetchone() == ("Test FARM", "Renamed")


def test_password_hash_is_never_logged(cur):
    user_id = make_user(cur, "BUYER")
    cur.execute("SELECT new_value ? 'password_hash', new_value ? 'email' FROM audit_logs "
                "WHERE entity_type = 'users' AND entity_id = %s", (str(user_id),))
    assert cur.fetchone() == (False, True)


def test_audit_log_rejects_update(cur):
    make_location(cur)
    with pytest.raises(psycopg.errors.InsufficientPrivilege, match="append-only"):
        cur.execute("UPDATE audit_logs SET action = 'FORGED' "
                    "WHERE id = (SELECT max(id) FROM audit_logs)")


def test_audit_log_rejects_delete(cur):
    make_location(cur)
    with pytest.raises(psycopg.errors.InsufficientPrivilege, match="append-only"):
        cur.execute("DELETE FROM audit_logs WHERE id = (SELECT max(id) FROM audit_logs)")


def test_chain_is_valid_after_normal_writes(cur):
    make_location(cur)
    make_location(cur)
    cur.execute("SELECT is_valid FROM audit_verify_chain()")
    assert cur.fetchone()[0] is True


def test_chain_detects_tampering(cur):
    """Even someone who can disable the protection trigger gets caught by the hash chain."""
    make_location(cur)
    make_location(cur)
    cur.execute("SELECT max(id) - 1 FROM audit_logs")
    victim = cur.fetchone()[0]

    # Simulate a malicious DBA: switch off the trigger and edit history.
    # (Runs inside the test transaction, which is rolled back afterwards.)
    cur.execute("ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete")
    cur.execute("UPDATE audit_logs SET new_value = '{\"name\": \"forged\"}' WHERE id = %s",
                (victim,))

    cur.execute("SELECT is_valid, first_broken_id FROM audit_verify_chain()")
    assert cur.fetchone() == (False, victim)


def test_app_role_cannot_write_audit_log_directly(cur):
    cur.execute("SET LOCAL ROLE app_user")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        cur.execute("INSERT INTO audit_logs (action, entity_type, prev_hash, row_hash) "
                    "VALUES ('FAKE', 'x', repeat('0',64), repeat('0',64))")
