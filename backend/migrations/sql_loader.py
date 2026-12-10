"""Helper so migrations can keep their SQL in readable .sql files."""

from pathlib import Path

from alembic import op

SQL_DIR = Path(__file__).parent / "sql"


def run_sql_file(name: str) -> None:
    sql = (SQL_DIR / name).read_text(encoding="utf-8")
    # Run on the raw psycopg connection with no parameters, so the whole file
    # (many statements, $$ function bodies, DO blocks) is sent in one go.
    # It still runs inside Alembic's transaction because it is the same connection.
    op.get_bind().connection.driver_connection.execute(sql)
