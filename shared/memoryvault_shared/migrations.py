"""Small schema upgrades for existing databases, safe to run on every startup.

`Base.metadata.create_all` only creates missing tables; it never renames tables
or adds columns to tables that already exist. `upgrade_schema` renames tables
first (so create_all doesn't make an empty table under the new name), then
creates missing tables, then adds missing columns.
"""
import logging

from sqlalchemy import Connection, Engine, inspect, text

from memoryvault_shared import models

logger = logging.getLogger(__name__)

# (old table name, new table name)
_RENAMED_TABLES: list[tuple[str, str]] = [
    ("rag_jobs", "embedding_jobs"),
    ("reindex_jobs", "map_layout_jobs"),
]

# (table, column, column definition used in ALTER TABLE ... ADD COLUMN)
_ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("tags", "color", "VARCHAR NOT NULL DEFAULT 'grey'"),
    ("scan_jobs", "ingested_at", "DATETIME"),
    ("scan_jobs", "transcribe_started_at", "DATETIME"),
    ("video_semantic_index", "map_z", "FLOAT"),
    ("videos", "thumbnail_time_sec", "FLOAT"),
]


def _drop_indexes(conn: Connection, table: str) -> None:
    for index in inspect(conn).get_indexes(table):
        if index["name"]:
            conn.execute(text(f"DROP INDEX IF EXISTS {index['name']}"))


def _rename_table(conn: Connection, old: str, new: str) -> None:
    tables = set(inspect(conn).get_table_names())
    if old not in tables:
        return
    if new in tables:
        # Both names exist, e.g. a database from before an earlier rename in the other direction.
        if not conn.execute(text(f"SELECT COUNT(*) FROM {old}")).scalar():
            logger.info("Dropping empty table %s; %s already exists", old, new)
            conn.execute(text(f"DROP TABLE {old}"))
            return
        aside = f"{new}_legacy"
        logger.warning("Moving stale table %s aside to %s", new, aside)
        _drop_indexes(conn, new)
        conn.execute(text(f"ALTER TABLE {new} RENAME TO {aside}"))

    logger.info("Renaming table %s to %s", old, new)
    # Indexes keep their old names after a rename; recreate them under the model's names.
    _drop_indexes(conn, old)
    conn.execute(text(f"ALTER TABLE {old} RENAME TO {new}"))
    for index in models.Base.metadata.tables[new].indexes:
        index.create(conn, checkfirst=True)


def upgrade_schema(engine: Engine) -> None:
    for old, new in _RENAMED_TABLES:
        try:
            with engine.begin() as conn:
                _rename_table(conn, old, new)
        except Exception:
            # Another service may have renamed it at the same moment.
            if old in set(inspect(engine).get_table_names()):
                raise

    models.Base.metadata.create_all(bind=engine)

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
