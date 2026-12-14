import json
import logging
import os
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timezone

from memoryvault_shared.database import engine, SessionLocal
from memoryvault_shared import models
from memoryvault_shared.migrations import upgrade_schema

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(threadName)s] %(name)s %(levelname)s %(message)s",
)
logger = logging.getLogger(__name__)

POLL_INTERVAL = int(os.getenv("WORKER_POLL_INTERVAL", "5"))
# How many new files are ingested (hashed, remuxed, thumbnailed, added to the
# library) at once. Transcription always runs one file at a time.
INGEST_CONCURRENCY = max(1, int(os.getenv("SCAN_INGEST_CONCURRENCY", "4")))


def _startup_recovery() -> None:
    """Reset any pending/processing jobs left over from a previous worker crash."""
    db = SessionLocal()
    try:
        # "processing" is the pre-split status; ingest resumes those safely.
        jobs = db.query(models.ScanJob).filter(
            models.ScanJob.status.in_(["ingesting", "processing"])
        ).all()
        for job in jobs:
            job.status = "pending"
            job.started_at = None
            job.finished_at = None
        db.commit()
        if jobs:
            logger.info("Startup: reset %d interrupted ingest job(s) to pending", len(jobs))

        transcribing = db.query(models.ScanJob).filter(
            models.ScanJob.status == "transcribing"
        ).all()
        for job in transcribing:
            job.status = "queued"
            job.transcribe_started_at = None
        db.commit()
        if transcribing:
            logger.info("Startup: requeued %d interrupted transcription(s)", len(transcribing))

        layout_jobs = db.query(models.MapLayoutJob).filter(
            models.MapLayoutJob.status.in_(["pending", "processing"])
        ).all()
        for job in layout_jobs:
            job.status = "pending"
            job.started_at = None
            job.finished_at = None
        db.commit()
        if layout_jobs:
            logger.info("Startup: reset %d incomplete map layout job(s) to pending", len(layout_jobs))

        retranscribe_jobs = db.query(models.RetranscribeJob).filter(
            models.RetranscribeJob.status == "processing"
        ).all()
        for job in retranscribe_jobs:
            job.status = "pending"
            job.started_at = None
            job.finished_at = None
        db.commit()
        if retranscribe_jobs:
            logger.info("Startup: reset %d incomplete re-transcribe job(s) to pending", len(retranscribe_jobs))

        embedding_jobs = db.query(models.EmbeddingJob).filter(
            models.EmbeddingJob.status.in_(["chunking", "embedding"])
        ).all()
        for job in embedding_jobs:
            job.status = "pending"
            job.chunked_at = None
            job.embedded_at = None
        db.commit()
        if embedding_jobs:
            logger.info("Startup: reset %d incomplete embedding job(s) to pending", len(embedding_jobs))
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Ingest: claim pending scan jobs and run them on a thread pool
# ---------------------------------------------------------------------------

def _claim_pending_scan_jobs(limit: int) -> list[int]:
    """Mark up to `limit` pending scan jobs as ingesting and return their ids."""
    db = SessionLocal()
    try:
        ids = [
            r[0] for r in db.query(models.ScanJob.id)
            .filter(models.ScanJob.status == "pending")
            .order_by(models.ScanJob.id.asc())
            .limit(limit)
            .all()
        ]
        claimed = []
        for job_id in ids:
            updated = db.query(models.ScanJob).filter(
                models.ScanJob.id == job_id,
                models.ScanJob.status == "pending",
            ).update({
                "status": "ingesting",
                "started_at": datetime.now(timezone.utc),
                "ingested_at": None,
                "transcribe_started_at": None,
                "finished_at": None,
                "error_message": None,
            }, synchronize_session=False)
            if updated:
                claimed.append(job_id)
        db.commit()
        return claimed
    finally:
        db.close()


def _run_ingest_dispatcher(transcribe_wakeup: threading.Event) -> None:
    """Keep up to INGEST_CONCURRENCY ingest jobs running. Never returns."""
    from app.services.scanner import ingest_job

    slot_freed = threading.Event()

    def ingest(job_id: int) -> None:
        if ingest_job(job_id):
            transcribe_wakeup.set()

    in_flight: set[Future] = set()
    with ThreadPoolExecutor(max_workers=INGEST_CONCURRENCY, thread_name_prefix="ingest") as pool:
        while True:
            slot_freed.clear()
            in_flight = {f for f in in_flight if not f.done()}
            free = INGEST_CONCURRENCY - len(in_flight)
            if free > 0:
                try:
                    job_ids = _claim_pending_scan_jobs(free)
                except Exception:
                    logger.exception("Could not claim pending scan jobs")
                    job_ids = []
                for job_id in job_ids:
                    future = pool.submit(ingest, job_id)
                    future.add_done_callback(lambda _: slot_freed.set())
                    in_flight.add(future)
            # Wake early when a slot frees up so the next file starts right away.
            slot_freed.wait(POLL_INTERVAL)


# ---------------------------------------------------------------------------
# Transcription: one job at a time, re-transcriptions first
# ---------------------------------------------------------------------------

def _next_job_id(model, status: str) -> int | None:
    db = SessionLocal()
    try:
        row = (
            db.query(model.id)
            .filter(model.status == status)
            .order_by(model.id.asc())
            .first()
        )
        return row[0] if row else None
    finally:
        db.close()


def _run_next_transcription() -> bool:
    """Run one transcription. Returns False if there was nothing to do."""
    from app.services.scanner import process_retranscribe_job, transcribe_job

    # User-triggered re-transcriptions jump ahead of bulk scan jobs.
    job_id = _next_job_id(models.RetranscribeJob, "pending")
    if job_id is not None:
        process_retranscribe_job(job_id)
        return True

    job_id = _next_job_id(models.ScanJob, "queued")
    if job_id is not None:
        transcribe_job(job_id)
        return True

    return False


def _transcription_loop(wakeup: threading.Event) -> None:
    while True:
        wakeup.clear()
        try:
            did_work = _run_next_transcription()
        except Exception:
            logger.exception("Unexpected error in transcription loop")
            did_work = False
        if not did_work:
            wakeup.wait(POLL_INTERVAL)


def _enqueue_map_layout() -> None:
    """Queue an incremental map layout run unless one is already waiting."""
    db = SessionLocal()
    try:
        already_pending = db.query(models.MapLayoutJob.id).filter(
            models.MapLayoutJob.status == "pending"
        ).first()
        if already_pending is None:
            db.add(models.MapLayoutJob(mode="incremental"))
            db.commit()
            logger.info("Queued map layout job after new embeddings")
    finally:
        db.close()


def _process_pending_map_layout_jobs() -> int:
    from app.services.map_layout import compute_map_layout

    db = SessionLocal()
    try:
        job_ids = [
            r[0] for r in db.query(models.MapLayoutJob.id)
            .filter(models.MapLayoutJob.status == "pending")
            .order_by(models.MapLayoutJob.id.asc())
            .all()
        ]
    finally:
        db.close()

    for job_id in job_ids:
        db = SessionLocal()
        try:
            job = db.query(models.MapLayoutJob).filter(models.MapLayoutJob.id == job_id).first()
            if job is None:
                continue

            job.status = "processing"
            job.started_at = datetime.now(timezone.utc)
            db.commit()

            try:
                result = compute_map_layout(db, mode=str(job.mode))
                job.status = "done"
                job.result_json = json.dumps(result)
                logger.info(
                    "Map layout job %d done: %d points, %d vectors recomputed",
                    job_id, result["points_written"], result["videos_recomputed"],
                )
            except Exception as exc:
                db.rollback()
                job.status = "error"
                job.error_message = str(exc)
                logger.error("Map layout job %d failed: %s", job_id, exc)

            job.finished_at = datetime.now(timezone.utc)
            db.commit()
        except Exception:
            logger.exception("Unexpected error processing map layout job %d", job_id)
            db.rollback()
        finally:
            db.close()

    return len(job_ids)


def _process_pending_embedding_jobs() -> int:
    """Run pending embedding jobs; returns how many succeeded."""
    from app.services.chunker import chunk_video
    from app.services.chunk_embedder import embed_chunks_for_video

    db = SessionLocal()
    try:
        job_ids = [
            r[0] for r in db.query(models.EmbeddingJob.id)
            .filter(models.EmbeddingJob.status == "pending")
            .order_by(models.EmbeddingJob.id.asc())
            .all()
        ]
    finally:
        db.close()

    succeeded = 0
    for job_id in job_ids:
        db = SessionLocal()
        try:
            job = db.query(models.EmbeddingJob).filter(models.EmbeddingJob.id == job_id).first()
            if job is None:
                continue

            video_id = job.video_id
            job.status = "chunking"
            db.commit()

            chunk_video(video_id, db)
            job.chunked_at = datetime.now(timezone.utc)
            job.status = "embedding"
            db.commit()

            embed_chunks_for_video(video_id, db)
            job.embedded_at = datetime.now(timezone.utc)
            job.status = "done"
            job.error_message = None
            db.commit()
            succeeded += 1
            logger.info("Embedding job %d done (video %d)", job_id, video_id)
        except Exception as exc:
            logger.exception("Embedding job %d failed: %s", job_id, exc)
            db.rollback()
            try:
                job = db.query(models.EmbeddingJob).filter(models.EmbeddingJob.id == job_id).first()
                if job:
                    job.status = "error"
                    job.error_message = str(exc)
                    db.commit()
            except Exception:
                pass
        finally:
            db.close()

    return succeeded


# ---------------------------------------------------------------------------
# Indexing: map layout and embedding jobs
# ---------------------------------------------------------------------------

def _indexing_loop() -> None:
    while True:
        try:
            layout_count = _process_pending_map_layout_jobs()
            if layout_count:
                logger.info("Processed %d map layout job(s)", layout_count)
        except Exception:
            logger.exception("Unexpected error in map layout job loop")

        try:
            embedding_count = _process_pending_embedding_jobs()
            if embedding_count:
                logger.info("Finished %d embedding job(s)", embedding_count)
                # One layout run per batch; it runs at the top of the next iteration.
                _enqueue_map_layout()
        except Exception:
            logger.exception("Unexpected error in embedding job loop")

        time.sleep(POLL_INTERVAL)


if __name__ == "__main__":
    upgrade_schema(engine)

    logger.info(
        "Worker started. Poll interval: %ds, ingest concurrency: %d",
        POLL_INTERVAL, INGEST_CONCURRENCY,
    )
    _startup_recovery()

    transcribe_wakeup = threading.Event()
    threading.Thread(
        target=_transcription_loop, args=(transcribe_wakeup,), name="transcribe", daemon=True
    ).start()
    threading.Thread(target=_indexing_loop, name="indexing", daemon=True).start()

    from app.services.scanner import regenerate_thumbnails
    threading.Thread(target=regenerate_thumbnails, name="thumbnails", daemon=True).start()

    _run_ingest_dispatcher(transcribe_wakeup)
