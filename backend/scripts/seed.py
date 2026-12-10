"""Seed the database with realistic demo data and PLANTED fraud.

Usage (from the backend folder):
    .venv\\Scripts\\python.exe -m scripts.seed --reset

--reset drops and recreates the schema first (via Alembic), so the script can be
re-run any time. Without --reset it refuses to run on a database that already has users.

The random generator uses a fixed seed, so every run produces the same data.
The list of planted fraud is written to scripts/planted_fraud.json; Phase 3 uses
it to measure how much of it the fraud engine catches (precision / recall).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import bcrypt
import psycopg

from app.core.config import get_settings

BACKEND_DIR = Path(__file__).resolve().parent.parent
OUT_FILE = Path(__file__).resolve().parent / "planted_fraud.json"
DEMO_FILE = Path(__file__).resolve().parent / "demo_users.md"

SEED = 42
DEMO_PASSWORD = "demo1234"          # demo accounts only, see scripts/demo_users.md
EMAIL_DOMAIN = "agritrust.demo"
WINDOW_START = datetime(2026, 8, 1, 6, 0, tzinfo=UTC)   # completed journeys: Aug-Nov 2026
RECENT_START = datetime(2026, 12, 2, 6, 0, tzinfo=UTC)  # in-progress batches: early Dec
ROAD_FACTOR = 1.3                   # road distance is roughly 1.3x straight-line distance
NORMAL_BATCHES = 480

# crop: (max yield kg/ha, max weight loss % per step, max weight gain % per step)
CROPS = {
    "wheat": (6000, 3, 1),
    "rice": (7000, 3, 1),
    "tomato": (50000, 10, 1),
    "onion": (35000, 6, 1),
    "potato": (40000, 6, 1),
    "grape": (30000, 8, 1),
}

# (farm name, lat, lon, crops). Farm i belongs to farmer i.
FARMS = [
    ("Nashik Grape & Onion Farm", 19.9975, 73.7898, ["grape", "onion"]),
    ("Ludhiana Wheat Fields", 30.9010, 75.8573, ["wheat", "potato"]),
    ("Karnal Basmati Farm", 29.6857, 76.9905, ["rice", "wheat"]),
    ("Indore Potato Farm", 22.7196, 75.8577, ["potato", "onion"]),
    ("Kolar Tomato Farm", 13.1360, 78.1292, ["tomato"]),
    ("Jalgaon Onion Farm", 21.0077, 75.5626, ["onion"]),
    ("Agra Potato Farm", 27.1767, 78.0081, ["potato"]),
    ("Belagavi Tomato Farm", 15.8497, 74.4977, ["tomato"]),
    # The last two are planted MASS_BALANCE frauds: tiny land, huge output.
    ("Raipur Rice Plot", 21.2514, 81.6296, ["rice"]),
    ("Sangli Tomato Plot", 16.8524, 74.5815, ["tomato"]),
]
NORMAL_FARMS = 8
# farm index: (crop, area ha, number of batches, kg per batch)
MASS_BALANCE_FARMS = {8: ("rice", 1.0, 4, 5000), 9: ("tomato", 0.5, 10, 6000)}

WAREHOUSES = [
    ("Pune Cold Storage", 18.5204, 73.8567),
    ("Indore Agri Warehouse", 22.7533, 75.8937),
    ("Delhi Narela Warehouse", 28.8526, 77.0929),
]
MARKETS = [
    ("Mumbai Vashi APMC", 19.0771, 72.9986),
    ("Delhi Azadpur Mandi", 28.7077, 77.1747),
    ("Bengaluru Yeshwanthpur Market", 13.0280, 77.5400),
    ("Hyderabad Bowenpally Market", 17.4710, 78.4810),
    ("Ahmedabad Jamalpur Market", 23.0170, 72.5850),
    ("Kolkata Koley Market", 22.5650, 88.3700),
    ("Chennai Koyambedu Market", 13.0694, 80.1948),
    ("Jaipur Muhana Mandi", 26.8100, 75.7500),
]

FIRST_NAMES = [
    "Aarav", "Vivaan", "Aditya", "Ishaan", "Kabir", "Rohan", "Arjun", "Sai", "Ananya", "Diya",
    "Priya", "Kavya", "Meera", "Neha", "Pooja", "Rahul", "Suresh", "Ramesh", "Vikram", "Manoj",
    "Sunita", "Lakshmi", "Gopal", "Harish", "Imran", "Farhan", "Gurpreet", "Simran", "Deepak",
    "Anil", "Nikhil", "Tanvi", "Yash",
]
LAST_NAMES = [
    "Sharma", "Patil", "Reddy", "Singh", "Kumar", "Iyer", "Desai", "Khan", "Gupta", "Naidu",
    "Joshi", "Verma", "Kulkarni", "Gill", "Das",
]

# role key prefix, role enum, count
USER_GROUPS = [
    ("admin", "ADMIN", 1),
    ("analyst", "ANALYST", 2),
    ("inspector", "INSPECTOR", 10),
    ("transporter", "TRANSPORTER", 4),
    ("warehouse", "WAREHOUSE", 3),
    ("farmer", "FARMER", 10),
    ("buyer", "BUYER", 3),
]
BIASED_INSPECTOR = 9    # inspector10 gives almost everyone grade A

# How many of each planted fraud
N_IMPOSSIBLE_TRAVEL = 6
N_WEIGHT_ANOMALY = 8
N_DOUBLE_DELIVERY = 4
N_CERT_REUSE = 5

rng = random.Random(SEED)


# ------------------------------------------------------------------ helpers
def road_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Haversine (great-circle) distance x road factor."""
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return round(2 * 6371 * math.asin(math.sqrt(h)) * ROAD_FACTOR, 2)


def coords(loc: tuple[str, int]) -> tuple[float, float]:
    kind, i = loc
    row = {"farm": FARMS, "wh": WAREHOUSES, "mkt": MARKETS}[kind][i]
    return row[1], row[2]


def hrs(h: float) -> timedelta:
    return timedelta(hours=h)


def lose(weight: float, crop: str) -> float:
    """Normal weight loss for one step: well inside the crop's allowed limit."""
    max_loss = CROPS[crop][1]
    return round(weight * (1 - rng.uniform(0, max_loss * 0.35) / 100), 2)


# ------------------------------------------------------------------ planning
def plan_batches() -> list[dict]:
    """Decide every batch's farm, crop, weight, harvest time and stage."""
    specs = []
    for _ in range(NORMAL_BATCHES):
        farm = rng.randrange(NORMAL_FARMS)
        r = rng.random()
        stage = ("created" if r < 0.04 else "in_storage" if r < 0.08
                 else "in_transit" if r < 0.11 else "completed")
        start, span = (WINDOW_START, 116) if stage == "completed" else (RECENT_START, 6)
        specs.append({
            "farm": farm,
            "crop": rng.choice(FARMS[farm][3]),
            "weight": round(rng.uniform(800, 6000) / 10) * 10,
            "harvest": start + timedelta(days=rng.uniform(0, span)),
            "stage": stage,
            "tags": set(),
        })
    for farm, (crop, _area, n, kg) in MASS_BALANCE_FARMS.items():
        for _ in range(n):
            specs.append({
                "farm": farm, "crop": crop,
                "weight": round(kg * rng.uniform(0.95, 1.05) / 10) * 10,
                "harvest": WINDOW_START + timedelta(days=rng.uniform(0, 116)),
                "stage": "completed", "tags": {"MASS_BALANCE"},
            })

    specs.sort(key=lambda s: s["harvest"])
    for n, s in enumerate(specs, start=1):
        s["code"] = f"AGR-{s['harvest'].year}-{n:05d}"

    # Pick disjoint sets of completed normal batches to carry planted fraud
    pool = [s for s in specs if s["stage"] == "completed" and s["farm"] < NORMAL_FARMS]
    picks = iter(rng.sample(pool, N_IMPOSSIBLE_TRAVEL + N_WEIGHT_ANOMALY
                            + N_DOUBLE_DELIVERY + 2 * N_CERT_REUSE))
    for tag, n in [("IMPOSSIBLE_TRAVEL", N_IMPOSSIBLE_TRAVEL),
                   ("WEIGHT_ANOMALY", N_WEIGHT_ANOMALY),
                   ("DOUBLE_DELIVERY", N_DOUBLE_DELIVERY),
                   ("CERT_REUSE_SOURCE", N_CERT_REUSE),
                   ("CERT_REUSE_TARGET", N_CERT_REUSE)]:
        for _ in range(n):
            next(picks)["tags"].add(tag)
    return specs


def add_leg(b: dict, frm: tuple, to: tuple, t: datetime, weight: float,
            fast: bool = False) -> tuple[dict, datetime]:
    """One transport leg: PICKED_UP + SHIPPED at origin; arrival event added by caller."""
    dist = road_km(coords(frm), coords(to))
    transporter = rng.randrange(4)
    pickup = t + hrs(rng.uniform(2, 20))
    shipped = pickup + hrs(0.5)
    if fast:   # planted fraud: 250-700 km/h, impossible for a truck
        travel = dist / rng.uniform(250, 700)
    else:      # realistic: 35-60 km/h plus stops
        travel = dist / rng.uniform(35, 60) + rng.uniform(0.5, 3)
    leg = {"from": frm, "to": to, "distance": dist, "shipped_at": shipped,
           "delivered_at": shipped + hrs(travel), "transporter": transporter}
    b["legs"].append(leg)
    leg_no = len(b["legs"]) - 1
    b["events"].append(("PICKED_UP", frm, weight, pickup, ("transporter", transporter), leg_no))
    b["events"].append(("SHIPPED", frm, None, shipped, ("transporter", transporter), leg_no))
    return leg, leg["delivered_at"]


def build_journey(s: dict) -> None:
    """Fill in a batch's shipments (legs) and events according to its stage and tags."""
    farm_loc = ("farm", s["farm"])
    crop = s["crop"]
    s["legs"], s["events"] = [], []
    w = float(s["weight"])
    t = s["harvest"]
    s["events"].append(("CREATED", farm_loc, w, t, ("farmer", s["farm"]), None))
    if s["stage"] == "created":
        s["status"] = "CREATED"
        return

    here = farm_loc
    store = s["stage"] == "in_storage" or (rng.random() < 0.6)
    if store:
        wh = min(range(len(WAREHOUSES)),
                 key=lambda i: road_km(coords(farm_loc), coords(("wh", i))))
        wh_loc = ("wh", wh)
        leg, t = add_leg(s, here, wh_loc, t, w)
        w = lose(w, crop)
        s["events"].append(("STORED_IN", wh_loc, w, t, ("warehouse", wh), None))
        if s["stage"] == "in_storage":
            s["status"] = "IN_STORAGE"
            return
        t += timedelta(days=rng.uniform(1, 6))
        w = lose(w, crop)
        s["events"].append(("STORED_OUT", wh_loc, w, t, ("warehouse", wh), None))
        here = wh_loc

    fast = "IMPOSSIBLE_TRAVEL" in s["tags"]
    if fast:   # send it to the farthest market so the trip is clearly long
        market = max(range(len(MARKETS)), key=lambda i: road_km(coords(here), coords(("mkt", i))))
    else:
        market = rng.randrange(len(MARKETS))
    mkt_loc = ("mkt", market)
    leg, t = add_leg(s, here, mkt_loc, t, w, fast=fast)
    if s["stage"] == "in_transit":
        leg["delivered_at"] = None
        s["status"] = "IN_TRANSIT"
        return

    w = lose(w, crop)
    if "WEIGHT_ANOMALY" in s["tags"]:
        # Half gain weight (dilution / stones), half lose a lot (theft)
        factor = rng.uniform(1.12, 1.20) if rng.random() < 0.5 else rng.uniform(0.65, 0.75)
        w = round(w * factor, 2)
    s["events"].append(("DELIVERED", mkt_loc, w, t, ("transporter", leg["transporter"]),
                        len(s["legs"]) - 1))
    s["status"] = "DELIVERED"
    s["delivered_weight"], s["delivered_time"], s["market"] = w, t, market

    if rng.random() < 0.7:
        sold = t + hrs(rng.uniform(2, 30))
        s["events"].append(("SOLD", mkt_loc, None, sold, ("buyer", rng.randrange(3)), None))
        s["status"] = "SOLD"

    if "DOUBLE_DELIVERY" in s["tags"]:
        # The same batch "delivered" again to another market a few days later
        other = rng.choice([i for i in range(len(MARKETS)) if i != market])
        again = t + timedelta(days=rng.uniform(1, 3))
        s["events"].append(("DELIVERED", ("mkt", other), w, again,
                            ("transporter", (leg["transporter"] + 1) % 4), None))


def plan_certificates(specs: list[dict]) -> None:
    """About 80% of batches get a certificate; inspector10 is biased towards grade A."""
    a_rate = {i: rng.uniform(0.28, 0.42) for i in range(10)}
    for s in specs:
        if "CERT_REUSE_TARGET" in s["tags"]:
            s["cert"] = None          # gets a copied certificate later
            continue
        if "CERT_REUSE_SOURCE" not in s["tags"] and rng.random() >= 0.8:
            s["cert"] = None
            continue
        inspector = BIASED_INSPECTOR if rng.random() < 0.12 else rng.randrange(9)
        if inspector == BIASED_INSPECTOR:
            grade = "A" if rng.random() < 0.95 else "B"
        else:
            r = rng.random()
            grade = "A" if r < a_rate[inspector] else "B" if r < a_rate[inspector] + 0.45 else "C"
        issued = s["harvest"] + hrs(rng.uniform(4, 40))
        pdf_bytes = f"seed-certificate-pdf|{s['code']}|{rng.random()}".encode()
        s["cert"] = {"inspector": inspector, "grade": grade, "issued": issued,
                     "hash": hashlib.sha256(pdf_bytes).hexdigest()}


# ------------------------------------------------------------------ database
def reset_schema() -> None:
    for args in (["downgrade", "base"], ["upgrade", "head"]):
        subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, check=True)


def insert(cur: psycopg.Cursor, sql: str, params: tuple) -> int:
    cur.execute(sql + " RETURNING id", params)
    return cur.fetchone()[0]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--reset", action="store_true", help="drop and recreate the schema first")
    args = parser.parse_args()

    if args.reset:
        print("Resetting schema (alembic downgrade base -> upgrade head)...")
        reset_schema()

    dsn = get_settings().database_url.replace("postgresql+psycopg://", "postgresql://")
    with psycopg.connect(dsn) as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM users")
        if cur.fetchone()[0] > 0:
            sys.exit("Database already has data. Re-run with --reset to start fresh.")

        print("Planning data...")
        specs = plan_batches()
        for s in specs:
            build_journey(s)
        plan_certificates(specs)

        print("Inserting users...")
        pw_hash = bcrypt.hashpw(DEMO_PASSWORD.encode(), bcrypt.gensalt(rounds=10)).decode()
        user_ids: dict[tuple[str, int], int] = {}
        all_names = [f"{first} {last}" for first in FIRST_NAMES for last in LAST_NAMES]
        names = iter(rng.sample(all_names, sum(n for _p, _r, n in USER_GROUPS)))
        demo_rows = []
        for prefix, role, count in USER_GROUPS:
            for i in range(count):
                key = prefix if count == 1 else f"{prefix}{i + 1}"
                email = f"{key}@{EMAIL_DOMAIN}"
                name = next(names)
                user_ids[(prefix, i)] = insert(
                    cur, "INSERT INTO users (name, email, password_hash, role) "
                         "VALUES (%s, %s, %s, %s)", (name, email, pw_hash, role))
                demo_rows.append((email, role, name))

        print("Inserting locations, crops, farms...")
        loc_ids: dict[tuple[str, int], int] = {}
        for i, (name, lat, lon, _c) in enumerate(FARMS):
            loc_ids[("farm", i)] = insert(
                cur, "INSERT INTO locations (name, type, lat, lon, managed_by) "
                     "VALUES (%s, 'FARM', %s, %s, %s)", (name, lat, lon, user_ids[("farmer", i)]))
        for i, (name, lat, lon) in enumerate(WAREHOUSES):
            loc_ids[("wh", i)] = insert(
                cur, "INSERT INTO locations (name, type, lat, lon, managed_by) "
                     "VALUES (%s, 'WAREHOUSE', %s, %s, %s)",
                (name, lat, lon, user_ids[("warehouse", i)]))
        for i, (name, lat, lon) in enumerate(MARKETS):
            loc_ids[("mkt", i)] = insert(
                cur, "INSERT INTO locations (name, type, lat, lon) "
                     "VALUES (%s, 'MARKET', %s, %s)", (name, lat, lon))

        for crop, (max_yield, max_loss, max_gain) in CROPS.items():
            cur.execute("INSERT INTO crop_profiles VALUES (%s, %s, %s, %s)",
                        (crop, max_yield, max_loss, max_gain))

        farm_ids = {}
        for i, (name, _lat, _lon, _crops) in enumerate(FARMS):
            area = MASS_BALANCE_FARMS[i][1] if i in MASS_BALANCE_FARMS else 0  # set below
            farm_ids[i] = insert(
                cur, "INSERT INTO farms (farmer_id, location_id, name, acreage_ha) "
                     "VALUES (%s, %s, %s, %s)",
                (user_ids[("farmer", i)], loc_ids[("farm", i)], name, max(area, 1)))

        # Land per crop: honest farms produce ~45% of the maximum possible yield
        totals: dict[tuple[int, str], float] = {}
        for s in specs:
            totals[(s["farm"], s["crop"])] = totals.get((s["farm"], s["crop"]), 0) + s["weight"]
        for (farm, crop), total in sorted(totals.items()):
            if farm in MASS_BALANCE_FARMS:
                area = MASS_BALANCE_FARMS[farm][1]
            else:
                area = math.ceil(total / (CROPS[crop][0] * 0.45) * 10) / 10 + 1
            cur.execute("INSERT INTO farm_crops VALUES (%s, %s, %s)", (farm_ids[farm], crop, area))
        cur.execute("UPDATE farms f SET acreage_ha = (SELECT sum(area_ha) FROM farm_crops fc "
                    "WHERE fc.farm_id = f.id)")

        print(f"Inserting {len(specs)} batches with shipments and events...")
        for s in specs:
            s["id"] = insert(
                cur, "INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, "
                     "harvest_date, status, created_by, created_at) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (s["code"], farm_ids[s["farm"]], s["crop"], s["weight"], s["harvest"].date(),
                 s["status"], user_ids[("farmer", s["farm"])], s["harvest"]))
            leg_ids = []
            for leg in s["legs"]:
                leg_ids.append(insert(
                    cur, "INSERT INTO shipments (batch_id, transporter_id, from_location_id, "
                         "to_location_id, distance_km, shipped_at, delivered_at, created_at) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    (s["id"], user_ids[("transporter", leg["transporter"])], loc_ids[leg["from"]],
                     loc_ids[leg["to"]], leg["distance"], leg["shipped_at"], leg["delivered_at"],
                     leg["shipped_at"])))
            s["shipment_ids"] = leg_ids
            s["event_ids"] = []
            for etype, loc, weight, when, who, leg_no in s["events"]:
                s["event_ids"].append(insert(
                    cur, "INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, "
                         "event_time, recorded_by, shipment_id, created_at) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    (s["id"], etype, loc_ids[loc], weight, when, user_ids[who],
                     leg_ids[leg_no] if leg_no is not None else None, when)))

        print("Inserting certificates...")
        cert_sql = ("INSERT INTO certificates (batch_id, inspector_id, grade, issued_at, "
                    "valid_until, cert_hash, s3_key, created_at) "
                    "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)")
        n_certs = 0
        for s in specs:
            c = s["cert"]
            if c:
                c["id"] = insert(cur, cert_sql, (
                    s["id"], user_ids[("inspector", c["inspector"])], c["grade"], c["issued"],
                    c["issued"] + timedelta(days=180), c["hash"],
                    f"seed/certificates/{s['code']}.pdf", c["issued"]))
                n_certs += 1

        # Planted CERT_REUSE: copy each source certificate's file onto a target batch
        sources = [s for s in specs if "CERT_REUSE_SOURCE" in s["tags"]]
        targets = [s for s in specs if "CERT_REUSE_TARGET" in s["tags"]]
        reuse_pairs = []
        for src, tgt in zip(sources, targets, strict=True):
            issued = tgt["harvest"] + hrs(rng.uniform(4, 40))
            copied_id = insert(cur, cert_sql, (
                tgt["id"], user_ids[("inspector", rng.randrange(9))], src["cert"]["grade"],
                issued, issued + timedelta(days=180), src["cert"]["hash"],
                f"seed/certificates/{tgt['code']}.pdf", issued))
            n_certs += 1
            reuse_pairs.append({
                "cert_hash": src["cert"]["hash"],
                "batch_ids": [src["id"], tgt["id"]],
                "batch_codes": [src["code"], tgt["code"]],
                "certificate_ids": [src["cert"]["id"], copied_id],
            })

        conn.commit()

        # ---------------------------------------------------- ground truth
        def tagged(tag: str) -> list[dict]:
            return [s for s in specs if tag in s["tags"]]

        truth = {
            "CERT_REUSE": reuse_pairs,
            "DOUBLE_DELIVERY": [{"batch_id": s["id"], "batch_code": s["code"]}
                                for s in tagged("DOUBLE_DELIVERY")],
            "IMPOSSIBLE_TRAVEL": [{"batch_id": s["id"], "batch_code": s["code"],
                                   "shipment_id": s["shipment_ids"][-1],
                                   "distance_km": s["legs"][-1]["distance"]}
                                  for s in tagged("IMPOSSIBLE_TRAVEL")],
            "WEIGHT_ANOMALY": [{"batch_id": s["id"], "batch_code": s["code"]}
                               for s in tagged("WEIGHT_ANOMALY")],
            "INSPECTOR_BIAS": [{"inspector_id": user_ids[("inspector", BIASED_INSPECTOR)],
                                "email": f"inspector{BIASED_INSPECTOR + 1}@{EMAIL_DOMAIN}"}],
            "MASS_BALANCE": [{"farm_id": farm_ids[f], "farm": FARMS[f][0], "crop_type": crop}
                             for f, (crop, *_rest) in MASS_BALANCE_FARMS.items()],
        }
        OUT_FILE.write_text(json.dumps(truth, indent=2) + "\n", encoding="utf-8")

        lines = ["# Demo users", "",
                 f"Generated by `scripts/seed.py`. Every account uses the password "
                 f"`{DEMO_PASSWORD}`.", "These are demo-only accounts; never reuse this "
                 "password anywhere real.", "",
                 "| Email | Role | Name |", "|---|---|---|"]
        lines += [f"| {e} | {r} | {n} |" for e, r, n in demo_rows]
        DEMO_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")

        cur.execute("SELECT count(*) FROM batch_events")
        n_events = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM shipments")
        n_ship = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM audit_logs")
        n_audit = cur.fetchone()[0]

    print("\nDone.")
    print(f"  users: {len(demo_rows)}   batches: {len(specs)}   shipments: {n_ship}   "
          f"events: {n_events}   certificates: {n_certs}   audit rows: {n_audit}")
    print(f"  planted fraud written to {OUT_FILE.relative_to(BACKEND_DIR)}")
    print(f"  demo login: any user above with password '{DEMO_PASSWORD}', "
          f"e.g. analyst1@{EMAIL_DOMAIN}")


if __name__ == "__main__":
    main()
