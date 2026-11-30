"""Small additive schema upgrades for existing databases.

`Base.metadata.create_all` only creates missing tables; it never adds columns to
tables that already exist. Each entry here adds one column if it is missing, so
it is safe to run on every startup.
"""
import logging

from sqlalchemy import Engine, inspect, text

logger = logging.getLogger(__name__)

# (table, column, column definition used in ALTER TABLE ... ADD COLUMN)
_ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("tags", "color", "VARCHAR NOT NULL DEFAULT 'grey'"),
    ("scan_jobs", "ingested_at", "DATETIME"),
    ("scan_jobs", "transcribe_started_at", "DATETIME"),
    ("video_semantic_index", "map_z", "FLOAT"),
]


def upgrade_schema(engine: Engine) -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    with engine.begin() as conn:
        for table, column, definition in _ADDED_COLUMNS:
            if table not in tables:
                continue
            existing = {c["name"] for c in inspector.get_columns(table)}
            if column in existing:
                continue
            logger.info("Adding column %s.%s", table, column)
            try:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
            except Exception:
                # Another service may have added it at the same moment.
                if column not in {c["name"] for c in inspect(conn).get_columns(table)}:
                    raise
