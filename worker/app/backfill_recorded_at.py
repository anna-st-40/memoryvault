"""Recompute recorded_at for existing videos using the current VIDEO_TIMEZONE logic.

Dry run by default; pass --apply to write changes.

    python -m app.backfill_recorded_at          # show what would change
    python -m app.backfill_recorded_at --apply  # write changes
"""

from __future__ import annotations

import argparse
from pathlib import Path

from memoryvault_shared import models
from memoryvault_shared.database import SessionLocal

from app.services.scanner import VIDEO_TIMEZONE, _get_recorded_at


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="write changes to the database")
    args = parser.parse_args()

    print(f"VIDEO_TIMEZONE={VIDEO_TIMEZONE.key}{'' if args.apply else '  (dry run)'}")
    changed = missing = 0
    with SessionLocal() as db:
        for video in db.query(models.Video).order_by(models.Video.id):
            if not Path(video.path).exists():
                print(f"  missing file, skipped: {video.path}")
                missing += 1
                continue
            new_value = _get_recorded_at(video.path)
            if new_value != video.recorded_at:
                print(f"  {video.filename}: {video.recorded_at} -> {new_value}")
                video.recorded_at = new_value
                changed += 1
        if args.apply:
            db.commit()
        else:
            db.rollback()

    verb = "Updated" if args.apply else "Would update"
    print(f"{verb} {changed} video(s); {missing} skipped for missing files.")


if __name__ == "__main__":
    main()
