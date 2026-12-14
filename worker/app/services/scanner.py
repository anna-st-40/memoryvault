"""Background video scanner for MemoryVault.

Processes ScanJob records from the database in two stages: ingest (remux/sort,
DB insert, thumbnail — parallel) and transcription (WhisperX — one at a time).

Directory roles:
  new/        Drop zone. Files here are sorted on next scan:
                - MTS  → remuxed MP4 goes to raw/, original MTS to originals/
                - other → moved directly to raw/
  raw/        Processed video files ready for transcription.
  originals/  Archive of original MTS files (never scanned for transcription).
"""

from __future__ import annotations

import glob
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from memoryvault_shared import models
from memoryvault_shared.database import SessionLocal

logger = logging.getLogger(__name__)

# --- Config ---
_base = os.environ["MEMORYVAULT_BASE"]
NEW_DIR: str = os.path.join(_base, "new")
ORIGINALS_DIR: str = os.path.join(_base, "originals")
RAW_DIR: str = os.path.join(_base, "raw")
THUMBNAILS_DIR: str = os.environ["THUMBNAILS_DIR"]
# Time zone the videos were recorded in. Metadata timestamps stored in UTC are
# converted to this zone so they line up with the date in the filename.
VIDEO_TIMEZONE = ZoneInfo(os.getenv("VIDEO_TIMEZONE", "UTC"))
_WHISPER_DEVICE = "cpu"
_WHISPER_COMPUTE_TYPE = "int8"

SCAN_EXTENSIONS: frozenset[str] = frozenset(
    {".mp4", ".mov", ".mts", ".mkv", ".avi", ".m4v", ".mpg", ".mpeg"}
)

# Cached WhisperX model — reused across jobs in the same worker process.
_whisper_cache: dict[str, Any] = {}

_MONTH_MAP = {
    "January": "01", "February": "02", "March": "03", "April": "04",
    "May": "05", "June": "06", "July": "07", "August": "08",
    "September": "09", "October": "10", "November": "11", "December": "12",
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _parse_filename_date(filename: str) -> str | None:
    """Extract ISO date from filenames like '2020-4April-13.MTS'. Returns '2020-04-13'."""
    match = re.match(r"(\d{4})[-_](\d+)(\w+)-(\d+)", filename)
    if not match:
        return None
    year, _, month_name, date_num = match.groups()
    month = _MONTH_MAP.get(month_name)
    if not month:
        return None
    return f"{year}-{month}-{date_num.zfill(2)}"


def _parse_filename_title(filename: str) -> str | None:
    """Extract an optional title after the date portion of a filename."""
    stem = Path(filename).stem
    if " " not in stem:
        return None
    candidate = stem.split(" ", 1)[1].strip()
    if not candidate or candidate.isdigit():
        return None
    return candidate


def _get_file_creation_time(path: Path) -> float:
    stat = path.stat()
    return getattr(stat, "st_birthtime", stat.st_mtime)


def _is_stable(path: str) -> bool:
    """Return True if file size and mtime are unchanged after 5 seconds."""
    try:
        s1 = os.stat(path)
        if s1.st_size == 0:
            return False
        time.sleep(5)
        s2 = os.stat(path)
        return s1.st_size == s2.st_size and s1.st_mtime == s2.st_mtime
    except OSError:
        return False


def _compute_file_hash(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _transcribe(file_path: str, model_name: str = "large-v3") -> dict[str, Any]:
    """Transcribe a video with WhisperX, reusing the cached model."""
    import whisperx  # noqa: PLC0415 — deferred import, slow to load
    if model_name not in _whisper_cache:
        logger.info("Loading WhisperX model '%s'...", model_name)
        _whisper_cache[model_name] = whisperx.load_model(
            model_name, device=_WHISPER_DEVICE, compute_type=_WHISPER_COMPUTE_TYPE
        )
    logger.info("Transcribing %s ...", file_path.split("/")[-1])
    audio = whisperx.load_audio(file_path)
    kwargs: dict[str, Any] = {"batch_size": 16}
    result = _whisper_cache[model_name].transcribe(audio, **kwargs)
    for idx, seg in enumerate(result.get("segments", [])):
        seg.setdefault("id", idx)
    return result


def _trim_hallucinations(transcription: dict[str, Any], duration: float) -> dict[str, Any]:
    """Drop or clamp segments that start at or beyond the actual video duration."""
    segments = [
        {**seg, "end": min(seg["end"], duration)}
        for seg in transcription.get("segments", [])
        if seg["start"] < duration
    ]
    return {**transcription, "segments": segments, "text": "".join(seg["text"] for seg in segments)}


def _get_video_metadata(video_path: str) -> dict[str, Any]:
    """Extract duration and creation time via ffprobe.

    metadata_time comes from the file's embedded tags when present, otherwise
    from its modification time; metadata_time_embedded says which.
    """
    result: dict[str, Any] = {"duration": None, "metadata_time": None, "metadata_time_embedded": False}
    try:
        dur = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", video_path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        if dur.stdout.strip():
            result["duration"] = float(dur.stdout.strip())

        meta = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format_tags:stream_tags",
             "-of", "json", video_path],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        if meta.stdout:
            data = json.loads(meta.stdout)
            creation_time: str | None = None
            for key in ["creation_time", "date", "DATE", "com.apple.quicktime.creationdate"]:
                creation_time = data.get("format", {}).get("tags", {}).get(key)
                if creation_time:
                    break
            if not creation_time:
                for stream in data.get("streams", []):
                    for key in ["creation_time", "date", "DATE"]:
                        creation_time = stream.get("tags", {}).get(key)
                        if creation_time:
                            break
                    if creation_time:
                        break
            if creation_time:
                try:
                    result["metadata_time"] = datetime.fromisoformat(
                        creation_time.replace("Z", "+00:00")
                    )
                except ValueError:
                    try:
                        result["metadata_time"] = datetime.strptime(
                            creation_time, "%Y-%m-%d %H:%M:%S"
                        )
                    except ValueError:
                        pass
    except Exception as exc:
        logger.warning("Could not get metadata for %s: %s", video_path, exc)

    if result["metadata_time"] is not None:
        result["metadata_time_embedded"] = True
    else:
        try:
            result["metadata_time"] = datetime.fromtimestamp(
                Path(video_path).stat().st_mtime, timezone.utc
            )
        except OSError:
            pass

    return result


def _to_local(dt: datetime) -> datetime:
    """Convert a timestamp to naive local time in VIDEO_TIMEZONE.

    Timestamps with an offset (e.g. UTC creation_time) are converted; naive ones
    are assumed to already be local.
    """
    if dt.tzinfo is None:
        return dt
    return dt.astimezone(VIDEO_TIMEZONE).replace(tzinfo=None)


def _get_recorded_at(video_path: str) -> str | None:
    """Derive recorded_at string from filename date + metadata time.

    Returns a naive local timestamp ("2020-12-31T23:58:00") when the metadata
    agrees with the filename date, otherwise just the filename date. Files whose
    name doesn't follow the date convention use the creation time embedded in
    their metadata instead (None if there is none).
    """
    filename_date = _parse_filename_date(Path(video_path).name)
    metadata = _get_video_metadata(video_path)
    metadata_time = metadata.get("metadata_time")
    if not filename_date:
        if metadata_time and metadata.get("metadata_time_embedded"):
            return _to_local(metadata_time).isoformat()
        return None
    if metadata_time:
        local_time = _to_local(metadata_time)
        if local_time.strftime("%Y-%m-%d") == filename_date:
            return local_time.isoformat()
    return filename_date


def _remux_mts(src: Path, dst: Path) -> None:
    """Remux MTS → MP4 using ffmpeg, preserving original timestamps."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    stat = src.stat()
    atime, mtime = stat.st_atime, stat.st_mtime
    birthtime = _get_file_creation_time(src)

    subprocess.run(
        ["ffmpeg", "-i", str(src), "-c:v", "copy", "-c:a", "aac", str(dst)],
        check=True, capture_output=True,
    )
    os.utime(dst, (atime, mtime))
    try:
        touch_fmt = datetime.fromtimestamp(birthtime).strftime("%Y%m%d%H%M.%S")
        subprocess.run(["touch", "-mt", touch_fmt, str(dst)], check=True)
    except Exception as exc:
        logger.warning("Could not restore creation time for %s: %s", dst, exc)


# Bump when thumbnail rendering changes; existing thumbnails are then redone
# once on worker startup (see regenerate_thumbnails).
THUMBNAIL_VERSION = 2


def _generate_thumbnail(video_path: Path, output_path: Path, ts: float = 2.5) -> None:
    """Extract a JPEG thumbnail from the video at timestamp ts.

    The frame is 640 px wide with square pixels at the video's display aspect
    ratio (after ffmpeg applies rotation metadata). Sizing by DAR rather than
    the stored pixel size matters for anamorphic footage (e.g. 1440x1080 shown
    as 16:9), which would otherwise come out squeezed, since browsers ignore a
    JPEG's pixel aspect. The UI letterboxes it with object-contain. Written to
    a temp file first so a failed run never leaves a broken thumbnail behind.
    """
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.stem}.tmp{output_path.suffix}")
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-ss", str(ts), "-i", str(video_path),
             "-vframes", "1", "-vf", "scale=640:trunc(640/dar/2)*2,setsar=1", "-q:v", "2", str(tmp_path)],
            check=True, capture_output=True,
        )
        if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            raise RuntimeError(f"ffmpeg produced no frame at {ts}s")
        os.replace(tmp_path, output_path)
    finally:
        tmp_path.unlink(missing_ok=True)


def regenerate_thumbnails() -> None:
    """Redo every thumbnail once after THUMBNAIL_VERSION changes.

    Thumbnails made before version 2 were forced to 640x360, which squashed
    portrait videos. A marker file in THUMBNAILS_DIR records the version done.
    """
    marker = Path(THUMBNAILS_DIR) / ".thumbnail-version"
    try:
        if int(marker.read_text().strip()) >= THUMBNAIL_VERSION:
            return
    except (OSError, ValueError):
        pass

    db = SessionLocal()
    try:
        videos = db.query(models.Video).filter(models.Video.thumbnail_path.isnot(None)).all()
        logger.info("Regenerating %d thumbnail(s) for thumbnail version %d", len(videos), THUMBNAIL_VERSION)
        done = 0
        for video in videos:
            if not os.path.isfile(video.path):
                continue
            try:
                _generate_thumbnail(Path(video.path), Path(THUMBNAILS_DIR) / f"{video.id}.jpg")
                done += 1
            except Exception as exc:
                logger.warning("Could not regenerate thumbnail for video %d: %s", video.id, exc)
        logger.info("Regenerated %d of %d thumbnail(s)", done, len(videos))
    finally:
        db.close()

    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(f"{THUMBNAIL_VERSION}\n")


def _year_folder(source_path: str) -> str:
    """Year folder for a file from new/: filename date, else metadata date, else 'unknown'."""
    date_str = _parse_filename_date(Path(source_path).name)
    if not date_str and os.path.exists(source_path):
        date_str = _get_recorded_at(source_path)
    return date_str[:4] if date_str else "unknown"


def _compute_raw_target(source_path: str) -> str:
    """Return the raw/ destination path for a file from new/."""
    p = Path(source_path)
    target_name = p.stem + ".mp4" if p.suffix.lower() == ".mts" else p.name
    if not os.path.exists(source_path) and not _parse_filename_date(p.name):
        # Already moved by an interrupted earlier attempt; its year came from
        # metadata we can no longer read from new/, so find where it went.
        moved = next(Path(RAW_DIR).glob(f"*/{glob.escape(target_name)}"), None)
        if moved is not None:
            return str(moved)
    return os.path.join(RAW_DIR, _year_folder(source_path), target_name)


def _compute_originals_target(source_path: str) -> str:
    """Return the originals/ archive path for an MTS file from new/."""
    p = Path(source_path)
    return os.path.join(ORIGINALS_DIR, _year_folder(source_path), p.name)


# ---------------------------------------------------------------------------
# Scan pipeline
#
# A ScanJob moves through two stages so new files show up in the library long
# before they are transcribed:
#
#   pending → ingesting → queued → transcribing → done
#                ↘ duplicate / error      ↘ error
#
# Ingest (stability check, hash/dedup, remux/move, Video insert, thumbnail) is
# cheap and runs for several jobs in parallel. Transcription is CPU-heavy and
# shares one WhisperX model, so it runs one job at a time.
# ---------------------------------------------------------------------------

# Per-hash locks so two files with identical content that are ingested at the
# same time can't both pass the duplicate check.
_hash_locks: dict[str, threading.Lock] = {}
_hash_locks_guard = threading.Lock()


@contextmanager
def _hash_lock(file_hash: str) -> Iterator[None]:
    with _hash_locks_guard:
        lock = _hash_locks.setdefault(file_hash, threading.Lock())
    with lock:
        yield


def ingest_job(job_id: int) -> bool:
    """Get a claimed ("ingesting") job's video into the library, ready to transcribe.

    Thread-safe: creates its own DB session. Returns True if the job ended up
    queued for transcription.
    """
    db: Session = SessionLocal()
    try:
        job = db.get(models.ScanJob, job_id)
        if job is None:
            return False

        source_path = str(job.source_path)

        # If the file was already moved to raw/ in a previous attempt, check stability there.
        stability_path = str(job.raw_path) if job.raw_path and os.path.exists(str(job.raw_path)) else source_path
        if not _is_stable(stability_path):
            _fail(db, job, "File failed stability check (size changed or file is empty)")
            return False

        try:
            file_hash = _compute_file_hash(stability_path)
        except Exception as exc:
            _fail(db, job, f"Hash computation failed: {exc}")
            return False

        job.file_hash = file_hash
        db.commit()

        with _hash_lock(file_hash):
            # --- Content-based deduplication ---
            existing_id = _existing_video_for_hash(db, file_hash, job)
            if existing_id is not None:
                _mark_duplicate(db, job, existing_id)
                return False

            # --- Prepare stage (new/ files only) ---
            if job.needs_remux:
                try:
                    job.raw_path = _prepare_new_file(source_path)
                except Exception as exc:
                    _fail(db, job, f"Prepare stage failed: {exc}")
                    return False
                db.commit()

            raw_path = str(job.raw_path)

            # --- Reuse an existing record, or create one now ---
            video = db.query(models.Video).filter(models.Video.path == raw_path).first()
            if video is not None and video.transcript_text is not None:
                logger.info("Video already in DB, skipping transcription: %s", raw_path)
                job.video_id = video.id
                _finish(db, job)
                return False

            if video is None:
                video = _create_video(db, job, raw_path, file_hash)
                if video is None:
                    return False
            else:
                logger.info("Resuming ingest for existing video id=%d", video.id)
                job.video_id = video.id
                db.commit()

        # --- Thumbnail ---
        if not video.thumbnail_path:
            thumbnail_path = Path(THUMBNAILS_DIR) / f"{video.id}.jpg"
            try:
                _generate_thumbnail(Path(raw_path), thumbnail_path)
                video.thumbnail_path = str(thumbnail_path)
                db.commit()
            except Exception as exc:
                logger.warning("Thumbnail failed for %s: %s", raw_path, exc)

        job.status = "queued"
        job.ingested_at = datetime.now(timezone.utc)
        db.commit()
        logger.info("Ingested %s → Video id=%d, queued for transcription", Path(raw_path).name, video.id)
        return True

    except Exception:
        logger.exception("Unexpected error ingesting job %d", job_id)
        _fail_by_id(db, job_id)
        return False
    finally:
        db.close()


def transcribe_job(job_id: int) -> None:
    """Transcribe a "queued" job's video. Must only run on the transcription thread."""
    db: Session = SessionLocal()
    try:
        job = db.get(models.ScanJob, job_id)
        if job is None or job.status != "queued":
            return

        job.status = "transcribing"
        job.transcribe_started_at = datetime.now(timezone.utc)
        db.commit()

        video = db.get(models.Video, job.video_id) if job.video_id is not None else None
        if video is None:
            _fail(db, job, "Video was removed before it could be transcribed")
            return

        # A re-transcribe job may have filled it in while this one was queued.
        if video.transcript_text is None:
            try:
                transcription = _transcribe(str(video.path))
            except Exception as exc:
                _fail(db, job, f"Transcription failed: {exc}")
                return
            if video.duration_sec is not None:
                transcription = _trim_hallucinations(transcription, video.duration_sec)
            _replace_transcript(db, video, transcription)

        _finish(db, job)
        logger.info("Transcribed %s (video id=%d)", Path(str(video.path)).name, video.id)

    except Exception:
        logger.exception("Unexpected error transcribing job %d", job_id)
        _fail_by_id(db, job_id)
    finally:
        db.close()


def _existing_video_for_hash(db: Session, file_hash: str, job: models.ScanJob) -> int | None:
    """Return the video id this content already belongs to, or None if it's new.

    A job resumed after a restart already registered the hash for its own video;
    that doesn't count as a duplicate.
    """
    known = db.query(models.KnownFileHash).filter(
        models.KnownFileHash.file_hash == file_hash
    ).first()
    if known is not None:
        if job.video_id is not None and known.video_id == job.video_id:
            return None
        return known.absorbed_into_video_id or known.video_id

    # Videos that predate hash tracking (or were created by concatenation).
    video = db.query(models.Video.id).filter(models.Video.file_hash == file_hash).first()
    if video is not None and video[0] != job.video_id:
        return video[0]
    return None


def _mark_duplicate(db: Session, job: models.ScanJob, video_id: int | None) -> None:
    source_path = str(job.source_path)
    logger.info("Duplicate content detected for %s (existing video_id=%s)", source_path, video_id)
    job.status = "duplicate"
    job.video_id = video_id
    job.finished_at = datetime.now(timezone.utc)
    db.commit()

    # Remove the duplicate file from new/ so it doesn't accumulate there.
    # Only delete the source; raw/ files are never touched here.
    if job.needs_remux and os.path.exists(source_path):
        try:
            os.remove(source_path)
            logger.info("Removed duplicate source file: %s", source_path)
        except OSError as exc:
            logger.warning("Could not remove duplicate source file %s: %s", source_path, exc)


def _prepare_new_file(source_path: str) -> str:
    """Move a file from new/ into raw/ (remuxing MTS), returning its raw/ path."""
    target_raw = _compute_raw_target(source_path)
    if Path(source_path).suffix.lower() == ".mts":
        if not os.path.exists(target_raw):
            _remux_mts(Path(source_path), Path(target_raw))
            logger.info("Remuxed %s → %s", source_path, target_raw)
        else:
            logger.info("Raw target already exists, skipping remux: %s", target_raw)

        originals_target = _compute_originals_target(source_path)
        if not os.path.exists(originals_target) and os.path.exists(source_path):
            Path(originals_target).parent.mkdir(parents=True, exist_ok=True)
            shutil.move(source_path, originals_target)
            logger.info("Archived original %s → %s", source_path, originals_target)
    else:
        if not os.path.exists(target_raw):
            Path(target_raw).parent.mkdir(parents=True, exist_ok=True)
            shutil.move(source_path, target_raw)
            logger.info("Moved %s → %s", source_path, target_raw)
        else:
            logger.info("Raw target already exists, skipping move: %s", target_raw)
    return target_raw


def _create_video(
    db: Session, job: models.ScanJob, raw_path: str, file_hash: str
) -> models.Video | None:
    """Insert the Video row (transcript_text stays NULL until transcription).

    Returns None if the job was resolved some other way (failed or duplicate).
    """
    try:
        video = models.Video(
            path=raw_path,
            filename=Path(raw_path).name,
            title=_parse_filename_title(Path(raw_path).name),
            recorded_at=_get_recorded_at(raw_path),
            duration_sec=_get_video_metadata(raw_path).get("duration"),
            transcript_text=None,
            thumbnail_path=None,
            file_hash=file_hash,
        )
        db.add(video)
        db.commit()
    except Exception as exc:
        db.rollback()
        existing = db.query(models.Video.id).filter(models.Video.file_hash == file_hash).first()
        if existing is not None:
            _mark_duplicate(db, job, existing[0])
        else:
            _fail(db, job, f"DB insert failed: {exc}")
        return None

    # Link the job immediately so a restart resumes this video instead of
    # treating its (soon-to-be-recorded) hash as a duplicate.
    job.video_id = video.id
    db.commit()

    # Record the hash so it persists even if this video is later deleted or concatenated.
    try:
        db.add(models.KnownFileHash(file_hash=file_hash, video_id=video.id))
        db.commit()
    except Exception:
        db.rollback()  # hash already recorded (shouldn't happen, but harmless)
    return video


def _replace_transcript(db: Session, video: models.Video, transcription: dict[str, Any]) -> None:
    """Replace a video's transcript text and segments (does not commit)."""
    video.transcript_text = transcription.get("text", "")
    db.query(models.TranscriptSegment).filter(
        models.TranscriptSegment.video_id == video.id
    ).delete()
    for seg in transcription.get("segments", []):
        db.add(models.TranscriptSegment(
            video_id=video.id,
            segment_index=int(seg["id"]),
            start_ms=int(seg["start"] * 1000),
            end_ms=int(seg["end"] * 1000),
            original_text=str(seg["text"]),
        ))


def _finish(db: Session, job: models.ScanJob) -> None:
    job.status = "done"
    job.error_message = None
    job.finished_at = datetime.now(timezone.utc)
    if job.video_id is not None:
        _upsert_embedding_job(db, job.video_id)
    db.commit()


def _upsert_embedding_job(db: Session, video_id: int) -> None:
    """Create a pending EmbeddingJob for video_id if one doesn't already exist."""
    existing = db.query(models.EmbeddingJob).filter(
        models.EmbeddingJob.video_id == video_id
    ).first()
    if existing is None:
        db.add(models.EmbeddingJob(video_id=video_id, status="pending"))


def _fail(db: Session, job: models.ScanJob, message: str) -> None:
    job.status = "error"
    job.error_message = message
    job.finished_at = datetime.now(timezone.utc)
    db.commit()
    logger.error("Job %d failed: %s", job.id, message)


def _fail_by_id(db: Session, job_id: int) -> None:
    db.rollback()
    try:
        job = db.get(models.ScanJob, job_id)
        if job:
            _fail(db, job, "Unexpected internal error")
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Re-transcription (replaces transcript for an existing video)
# ---------------------------------------------------------------------------

def process_retranscribe_job(job_id: int) -> None:
    db: Session = SessionLocal()
    try:
        job = db.query(models.RetranscribeJob).filter(models.RetranscribeJob.id == job_id).first()
        if job is None:
            return

        job.status = "processing"
        job.started_at = datetime.now(timezone.utc)
        db.commit()

        video = db.query(models.Video).filter(models.Video.id == job.video_id).first()
        if video is None:
            _fail_retranscribe(db, job, "Video no longer exists")
            return
        path = str(video.path)
        if not os.path.isfile(path):
            _fail_retranscribe(db, job, f"Video file not found on disk: {path}")
            return

        try:
            transcription = _transcribe(path)
        except Exception as exc:
            _fail_retranscribe(db, job, f"Transcription failed: {exc}")
            return

        duration = _get_video_metadata(path).get("duration")
        if duration is not None:
            transcription = _trim_hallucinations(transcription, duration)

        # Replace transcript text and all segments (manual corrections are discarded).
        _replace_transcript(db, video, transcription)

        # Old chunks point at the deleted segments — queue a re-chunk/re-embed.
        embedding_job = db.query(models.EmbeddingJob).filter(models.EmbeddingJob.video_id == video.id).first()
        if embedding_job is None:
            db.add(models.EmbeddingJob(video_id=video.id, status="pending"))
        else:
            embedding_job.status = "pending"
            embedding_job.error_message = None
            embedding_job.chunked_at = None
            embedding_job.embedded_at = None

        job.status = "done"
        job.error_message = None
        job.finished_at = datetime.now(timezone.utc)
        db.commit()
        logger.info("Re-transcription complete for video id=%d", video.id)

    except Exception:
        logger.exception("Unexpected error processing re-transcribe job %d", job_id)
        db.rollback()
        try:
            job = db.query(models.RetranscribeJob).filter(models.RetranscribeJob.id == job_id).first()
            if job:
                _fail_retranscribe(db, job, "Unexpected internal error")
        except Exception:
            pass
    finally:
        db.close()


def _fail_retranscribe(db: Session, job: models.RetranscribeJob, message: str) -> None:
    job.status = "error"
    job.error_message = message
    job.finished_at = datetime.now(timezone.utc)
    db.commit()
    logger.error("Re-transcribe job %d failed: %s", job.id, message)
