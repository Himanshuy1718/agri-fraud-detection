"""Small helpers that create test rows and return their ids."""

import hashlib
import uuid

import psycopg


def _id(cur: psycopg.Cursor, sql: str, params: tuple) -> int:
    cur.execute(sql + " RETURNING id", params)
    return cur.fetchone()[0]


def make_user(cur: psycopg.Cursor, role: str) -> int:
    email = f"test-{uuid.uuid4().hex[:10]}@example.com"
    return _id(cur, "INSERT INTO users (name, email, password_hash, role) VALUES (%s,%s,%s,%s)",
               ("Test User", email, "not-a-real-hash", role))


def make_location(cur: psycopg.Cursor, kind: str = "FARM") -> int:
    return _id(cur, "INSERT INTO locations (name, type, lat, lon) VALUES (%s,%s,%s,%s)",
               (f"Test {kind}", kind, 19.0, 73.0))


def make_crop(cur: psycopg.Cursor) -> str:
    cur.execute("INSERT INTO crop_profiles VALUES ('testcrop', 10000, 5, 1) "
                "ON CONFLICT (crop_type) DO NOTHING")
    return "testcrop"


def make_farm(cur: psycopg.Cursor, farmer_id: int) -> int:
    return _id(cur, "INSERT INTO farms (farmer_id, location_id, name, acreage_ha) "
                    "VALUES (%s,%s,%s,%s)", (farmer_id, make_location(cur), "Test Farm", 10))


def make_batch(cur: psycopg.Cursor, farm_id: int, farmer_id: int) -> int:
    return _id(cur, "INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, "
                    "harvest_date, created_by) VALUES (%s,%s,%s,%s,current_date,%s)",
               (f"TEST-{uuid.uuid4().hex[:8]}", farm_id, make_crop(cur), 1000, farmer_id))


def make_certificate(cur: psycopg.Cursor, batch_id: int, inspector_id: int,
                     content: str) -> int:
    cert_hash = hashlib.sha256(content.encode()).hexdigest()
    return _id(cur, "INSERT INTO certificates (batch_id, inspector_id, grade, valid_until, "
                    "cert_hash, s3_key) VALUES (%s,%s,'A',now() + interval '180 days',%s,%s)",
               (batch_id, inspector_id, cert_hash, "test/cert.pdf"))
