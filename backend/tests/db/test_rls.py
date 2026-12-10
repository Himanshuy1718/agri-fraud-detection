"""Row-Level Security: the database itself hides rows a user must not see."""

import psycopg
import pytest

from tests.db.helpers import make_batch, make_crop, make_farm, make_user


def act_as(cur, user_id, role):
    """What the API will do at the start of every request."""
    cur.execute("SET LOCAL ROLE app_user")
    cur.execute("SELECT set_config('app.current_user_id', %s, true), "
                "set_config('app.current_role', %s, true)", (str(user_id), role))


def visible_batch_ids(cur, ids):
    cur.execute("SELECT id FROM batches WHERE id = ANY(%s) ORDER BY id", (ids,))
    return [r[0] for r in cur.fetchall()]


def setup_two_farmers(cur):
    f1, f2 = make_user(cur, "FARMER"), make_user(cur, "FARMER")
    b1 = make_batch(cur, make_farm(cur, f1), f1)
    b2 = make_batch(cur, make_farm(cur, f2), f2)
    return f1, f2, b1, b2


def test_farmer_sees_only_own_batches(cur):
    f1, _f2, b1, b2 = setup_two_farmers(cur)
    act_as(cur, f1, "FARMER")
    assert visible_batch_ids(cur, [b1, b2]) == [b1]


def test_analyst_sees_all_batches(cur):
    _f1, _f2, b1, b2 = setup_two_farmers(cur)
    analyst = make_user(cur, "ANALYST")
    act_as(cur, analyst, "ANALYST")
    assert visible_batch_ids(cur, [b1, b2]) == [b1, b2]


def test_no_identity_means_no_rows(cur):
    """If the API ever forgets to say who the user is, nothing leaks."""
    _f1, _f2, b1, b2 = setup_two_farmers(cur)
    cur.execute("SET LOCAL ROLE app_user")
    assert visible_batch_ids(cur, [b1, b2]) == []


def test_farmer_cannot_create_batch_on_someone_elses_farm(cur):
    f1, f2 = make_user(cur, "FARMER"), make_user(cur, "FARMER")
    other_farm = make_farm(cur, f2)
    crop = make_crop(cur)
    act_as(cur, f1, "FARMER")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        cur.execute("INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, "
                    "harvest_date, created_by) VALUES ('X-1', %s, %s, 10, current_date, %s)",
                    (other_farm, crop, f1))
