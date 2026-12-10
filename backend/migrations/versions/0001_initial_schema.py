"""Initial schema: tables, audit hash chain, row-level security.

Revision ID: 0001
Revises:
Create Date: 2026-12-10
"""

from migrations.sql_loader import run_sql_file

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    run_sql_file("001_schema.sql")
    run_sql_file("002_audit.sql")
    run_sql_file("003_security.sql")


def downgrade() -> None:
    run_sql_file("down_all.sql")
