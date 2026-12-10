"""Database test fixture.

Every test gets a cursor inside one transaction that is ROLLED BACK afterwards,
so tests never leave data behind (not even audit rows). The schema must already
be migrated: `python -m alembic upgrade head`.
"""

from collections.abc import Iterator

import psycopg
import pytest

from app.core.config import get_settings


@pytest.fixture
def cur() -> Iterator[psycopg.Cursor]:
    dsn = get_settings().database_url.replace("postgresql+psycopg://", "postgresql://")
    try:
        conn = psycopg.connect(dsn, connect_timeout=3)
    except psycopg.OperationalError:
        pytest.skip("database not available (start it with: docker compose up -d)")
    try:
        with conn.cursor() as c:
            yield c
    finally:
        conn.rollback()
        conn.close()
