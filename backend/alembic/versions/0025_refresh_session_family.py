"""Group refresh sessions into families so reuse detection and logout stay per device.

Revision ID: 0025_refresh_session_family
Revises: 0024_weekly_reminder_week
"""

import sqlalchemy as sa

from alembic import op

revision = "0025_refresh_session_family"
down_revision = "0024_weekly_reminder_week"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("refresh_sessions", sa.Column("family_id", sa.Uuid(as_uuid=True)))
    # Phiên đang có mỗi cái là một family riêng (chưa biết chuỗi xoay vòng trước đó).
    op.execute("UPDATE refresh_sessions SET family_id = id")
    op.alter_column("refresh_sessions", "family_id", nullable=False)
    op.create_index("ix_refresh_sessions_family_id", "refresh_sessions", ["family_id"])


def downgrade() -> None:
    op.drop_index("ix_refresh_sessions_family_id", table_name="refresh_sessions")
    op.drop_column("refresh_sessions", "family_id")
