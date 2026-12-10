"""Constraints and indexes that protect data quality."""

import psycopg
import pytest

from tests.db.helpers import make_batch, make_certificate, make_farm, make_location, make_user


def test_negative_weight_is_rejected(cur):
    farmer = make_user(cur, "FARMER")
    batch = make_batch(cur, make_farm(cur, farmer), farmer)
    with pytest.raises(psycopg.errors.CheckViolation):
        cur.execute("INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, "
                    "event_time, recorded_by) VALUES (%s,'CREATED',%s,-5,now(),%s)",
                    (batch, make_location(cur), farmer))


def test_delivery_before_shipping_is_rejected(cur):
    farmer = make_user(cur, "FARMER")
    batch = make_batch(cur, make_farm(cur, farmer), farmer)
    with pytest.raises(psycopg.errors.CheckViolation):
        cur.execute("INSERT INTO shipments (batch_id, transporter_id, from_location_id, "
                    "to_location_id, distance_km, shipped_at, delivered_at) "
                    "VALUES (%s,%s,%s,%s,100,now(),now() - interval '1 hour')",
                    (batch, make_user(cur, "TRANSPORTER"), make_location(cur),
                     make_location(cur, "MARKET")))


def test_invalid_role_is_rejected(cur):
    with pytest.raises(psycopg.errors.InvalidTextRepresentation):
        cur.execute("INSERT INTO users (name, email, password_hash, role) "
                    "VALUES ('X', 'x@example.com', 'h', 'HACKER')")


def test_email_is_unique_ignoring_case(cur):
    cur.execute("INSERT INTO users (name, email, password_hash, role) "
                "VALUES ('A', 'Same@Example.com', 'h', 'BUYER')")
    with pytest.raises(psycopg.errors.UniqueViolation):
        cur.execute("INSERT INTO users (name, email, password_hash, role) "
                    "VALUES ('B', 'same@example.com', 'h', 'BUYER')")


def test_reused_certificate_hash_is_stored_not_rejected(cur):
    """Reuse must be recorded so the fraud engine can flag it."""
    farmer, inspector = make_user(cur, "FARMER"), make_user(cur, "INSPECTOR")
    farm = make_farm(cur, farmer)
    make_certificate(cur, make_batch(cur, farm, farmer), inspector, "same pdf")
    make_certificate(cur, make_batch(cur, farm, farmer), inspector, "same pdf")
    cur.execute("SELECT count(DISTINCT batch_id) FROM certificates WHERE cert_hash = "
                "encode(sha256('same pdf'::bytea), 'hex')")
    assert cur.fetchone()[0] == 2


def test_only_one_open_flag_per_problem(cur):
    sql = ("INSERT INTO fraud_flags (rule_code, severity, score, evidence, dedupe_key, "
           "detected_by, status) VALUES ('CERT_REUSE','HIGH',90,'{}','hash:abc','REALTIME',%s) "
           "RETURNING id")
    cur.execute(sql, ("NEW",))
    first = cur.fetchone()[0]
    cur.execute("SAVEPOINT s")
    with pytest.raises(psycopg.errors.UniqueViolation):
        cur.execute(sql, ("NEW",))
    cur.execute("ROLLBACK TO SAVEPOINT s")
    # Once the first flag is dismissed, the same problem may be flagged again
    cur.execute("UPDATE fraud_flags SET status = 'DISMISSED' WHERE id = %s", (first,))
    cur.execute(sql, ("NEW",))
    assert cur.fetchone()[0] != first


def test_closed_case_needs_a_decision(cur):
    analyst = make_user(cur, "ANALYST")
    cur.execute("INSERT INTO fraud_flags (rule_code, severity, score, evidence, dedupe_key, "
                "detected_by) VALUES ('CERT_REUSE','HIGH',90,'{}','hash:xyz','REALTIME') "
                "RETURNING id")
    flag = cur.fetchone()[0]
    with pytest.raises(psycopg.errors.CheckViolation):
        cur.execute("INSERT INTO cases (flag_id, opened_by, assigned_to, status) "
                    "VALUES (%s,%s,%s,'CLOSED')", (flag, analyst, analyst))
