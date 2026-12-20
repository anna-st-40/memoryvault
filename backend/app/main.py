import logging
import os
import re
from pathlib import Path
import subprocess
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func
from sqlalchemy.orm import Session

from collections import Counter

from memoryvault_shared.database import engine, get_db
from memoryvault_shared import models
from memoryvault_shared.embeddings import EMBEDDING_MODEL, current_chunk_embeddings, decode_vector, embed_query
from memoryvault_shared.migrations import upgrade_schema
from memoryvault_shared.thumbnails import generate_thumbnail, thumbnail_version_query
from app import schemas

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(name)s %(levelname)s %(message)s",
)

# Rename/create tables and add any columns newer code expects
upgrade_schema(engine)

app = FastAPI(title="MemoryVault API", version="0.1.0")

# Configure CORS
# In production (Docker), requests come through nginx
# In development, allow localhost origins
cors_origins = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount static files for thumbnails
thumbnails_dir = os.getenv("THUMBNAILS_DIR", str(Path(__file__).resolve().parent.parent / "thumbnails"))
os.makedirs(thumbnails_dir, exist_ok=True)
app.mount("/thumbnails", StaticFiles(directory=thumbnails_dir), name="thumbnails")


def _build_title(video: models.Video) -> str:
    title = (video.title if isinstance(video.title, str) else None)
    filename = (video.filename if isinstance(video.filename, str) else None)
    video_id = getattr(video, "id", None)
    return (title or filename or f"Video {video_id}").strip()


def _build_summary(video: models.Video, max_len: int = 220) -> str:
    transcript = video.transcript_text if isinstance(video.transcript_text, str) else ""
    text = transcript.strip().replace("\n", " ")
    if not text:
        return ""
    if len(text) <= max_len:
        return text
    return f"{text[:max_len].rstrip()}..."


def _build_thumbnail_url(video: models.Video) -> str | None:
    raw_thumbnail_path = getattr(video, "thumbnail_path", None)
    thumbnail_path = raw_thumbnail_path.strip() if type(raw_thumbnail_path) is str else None
    if not thumbnail_path:
        return None
    basename = os.path.basename(thumbnail_path)
    if not basename:
        return None
    return f"/thumbnails/{basename}{thumbnail_version_query(video)}"


def _to_semantic_map_point_from_index(
    video: models.Video,
    index_row: models.VideoSemanticIndex,
) -> schemas.SemanticMapPoint:
    video_id = getattr(video, "id", "")
    map_x_raw = getattr(index_row, "map_x", 0.0)
    map_y_raw = getattr(index_row, "map_y", 0.0)
    map_z_raw = getattr(index_row, "map_z", 0.0)
    map_x = float(map_x_raw) if isinstance(map_x_raw, (int, float)) else 0.0
    map_y = float(map_y_raw) if isinstance(map_y_raw, (int, float)) else 0.0
    map_z = float(map_z_raw) if isinstance(map_z_raw, (int, float)) else 0.0
    summary_text = index_row.summary_text if isinstance(index_row.summary_text, str) else None
    recorded_at = video.recorded_at if isinstance(video.recorded_at, str) else None
    duration_sec = float(video.duration_sec) if isinstance(video.duration_sec, (int, float)) else None
    cluster_label = index_row.cluster_label if isinstance(index_row.cluster_label, str) else None

    return schemas.SemanticMapPoint(
        id=str(video_id),
        x=map_x,
        y=map_y,
        z=map_z,
        title=_build_title(video),
        summary=(summary_text or _build_summary(video)),
        date=recorded_at,
        duration_sec=duration_sec,
        thumbnail_url=_build_thumbnail_url(video),
        video_url=f"/videos/{video_id}/stream",
        cluster_label=cluster_label,
        tags=[schemas.Tag.model_validate(tag) for tag in video.tags],
    )

# --- Video Endpoints ---

@app.post("/videos/", response_model=schemas.Video)
def create_video(video: schemas.VideoCreate, db: Session = Depends(get_db)):
    db_video = models.Video(**video.model_dump())
    db.add(db_video)
    db.commit()
    db.refresh(db_video)
    return db_video


# Scan job statuses that mean the job still has work to do.
SCAN_ACTIVE_STATUSES = ("pending", "ingesting", "queued", "transcribing")


def _attach_transcript_status(db: Session, videos: list[models.Video]) -> list[models.Video]:
    """Set `transcript_status` on each video (read by the response schema).

    The worker adds a video to the library before transcribing it, leaving
    transcript_text NULL. While it is being transcribed the status is
    "processing"; while a scan or re-transcribe job for it is still waiting its
    turn it is "queued"; if no job is left, transcription failed.
    """
    pending_ids = {v.id for v in videos if v.transcript_text is None}
    running_ids: set[int] = set()
    waiting_ids: set[int] = set()
    if pending_ids:
        for model, running, waiting in (
            (models.ScanJob, ("transcribing",), ("pending", "ingesting", "queued")),
            (models.RetranscribeJob, ("processing",), ("pending",)),
        ):
            rows = db.query(model.video_id, model.status).filter(
                model.video_id.in_(pending_ids),
                model.status.in_(running + waiting),
            ).all()
            for video_id, status in rows:
                (running_ids if status in running else waiting_ids).add(video_id)
    for v in videos:
        if v.id not in pending_ids:
            v.transcript_status = "ready"
        elif v.id in running_ids:
            v.transcript_status = "processing"
        elif v.id in waiting_ids:
            v.transcript_status = "queued"
        else:
            v.transcript_status = "failed"
    return videos


@app.get("/videos/", response_model=list[schemas.Video])
def read_videos(skip: int = 0, limit: int | None = None, db: Session = Depends(get_db)):
    videos = db.query(models.Video).order_by(models.Video.recorded_at.desc()).offset(skip).limit(limit).all()
    return _attach_transcript_status(db, videos)


@app.get("/videos/{video_id}", response_model=schemas.Video)
def read_video(video_id: int, db: Session = Depends(get_db)):
    video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    return _attach_transcript_status(db, [video])[0]


@app.patch("/videos/{video_id}", response_model=schemas.Video)
def update_video(video_id: int, video: schemas.VideoPatch, db: Session = Depends(get_db)):
    db_video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if db_video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    
    update_data = video.model_dump(exclude_unset=True)
    for key, value in update_data.items():
        setattr(db_video, key, value)
    
    db.commit()
    db.refresh(db_video)
    return _attach_transcript_status(db, [db_video])[0]


@app.get("/videos/{video_id}/stream")
def stream_video(video_id: int, db: Session = Depends(get_db)):
    video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    if not os.path.isfile(str(video.path)):
        raise HTTPException(status_code=404, detail="Video file not found on disk")
    return FileResponse(str(video.path), media_type="video/mp4")


@app.put("/videos/{video_id}/thumbnail", response_model=schemas.Video)
def set_video_thumbnail(video_id: int, req: schemas.VideoThumbnailSet, db: Session = Depends(get_db)):
    """Use the frame at req.time_sec as the thumbnail. The time is kept, so a
    later thumbnail regeneration renders the same frame."""
    video = _get_video_or_404(video_id, db)
    if not os.path.isfile(str(video.path)):
        raise HTTPException(status_code=404, detail="Video file not found on disk")

    # Not rounded: on e.g. 29.97 fps video, frames start at times like 7.2072s,
    # and rounding could move ts before the start of the frame the user saw.
    ts = req.time_sec
    if video.duration_sec:
        ts = min(ts, float(video.duration_sec))

    output_path = Path(thumbnails_dir) / f"{video.id}.jpg"
    try:
        generate_thumbnail(Path(str(video.path)), output_path, ts)
    except (subprocess.CalledProcessError, RuntimeError) as exc:
        logging.warning("Could not set thumbnail for video %d at %.3fs: %s", video.id, ts, exc)
        raise HTTPException(status_code=422, detail=f"Could not extract a frame at {ts:.3f}s")

    video.thumbnail_path = str(output_path)
    video.thumbnail_time_sec = ts
    db.commit()
    db.refresh(video)
    return _attach_transcript_status(db, [video])[0]


@app.post("/videos/{video_id}/retranscribe", response_model=schemas.RetranscribeJobStatus, status_code=202)
def retranscribe_video(video_id: int, db: Session = Depends(get_db)):
    """Queue a re-transcription; the worker replaces all transcript data when it runs."""
    video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    if not os.path.isfile(str(video.path)):
        raise HTTPException(status_code=404, detail="Video file not found on disk")

    # Reuse an already-queued job instead of stacking duplicates.
    job = db.query(models.RetranscribeJob).filter(
        models.RetranscribeJob.video_id == video_id,
        models.RetranscribeJob.status.in_(["pending", "processing"]),
    ).first()
    if job is None:
        job = models.RetranscribeJob(video_id=video_id, status="pending")
        db.add(job)
        db.commit()
        db.refresh(job)
    return _retranscribe_job_status(job, video)


@app.get("/retranscribe/jobs/{job_id}", response_model=schemas.RetranscribeJobStatus)
def read_retranscribe_job(job_id: int, db: Session = Depends(get_db)):
    job = db.query(models.RetranscribeJob).filter(models.RetranscribeJob.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    video = db.query(models.Video).filter(models.Video.id == job.video_id).first()
    return _retranscribe_job_status(job, video)


@app.get("/retranscribe/jobs", response_model=list[schemas.RetranscribeJobStatus])
def list_retranscribe_jobs(status: str | None = None, limit: int = 200, db: Session = Depends(get_db)):
    q = db.query(models.RetranscribeJob, models.Video).outerjoin(
        models.Video, models.RetranscribeJob.video_id == models.Video.id
    )
    if status:
        q = q.filter(models.RetranscribeJob.status == status)
    rows = q.order_by(models.RetranscribeJob.enqueued_at.desc()).limit(limit).all()
    return [_retranscribe_job_status(job, video) for job, video in rows]


def _retranscribe_job_status(
    job: models.RetranscribeJob, video: models.Video | None
) -> schemas.RetranscribeJobStatus:
    return schemas.RetranscribeJobStatus(
        id=job.id,
        video_id=job.video_id,
        video_title=video.title if video else None,
        video_filename=video.filename if video else None,
        status=job.status,
        error_message=job.error_message,
        enqueued_at=job.enqueued_at,
        started_at=job.started_at,
        finished_at=job.finished_at,
    )


@app.delete("/videos/{video_id}")
def delete_video(video_id: int, db: Session = Depends(get_db)):
    db_video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if db_video is None:
        raise HTTPException(status_code=404, detail="Video not found")

    db.delete(db_video)
    db.commit()
    return {"message": "Video deleted successfully"}


@app.post("/videos/concatenate", response_model=schemas.Video)
def concatenate_videos(req: schemas.ConcatenateRequest, db: Session = Depends(get_db)):
    """Concatenate multiple videos into one using ffmpeg concat demuxer."""
    import shutil
    import tempfile
    from pathlib import Path
    from app.config import parse_filename_title, RAW_DIR

    if len(req.video_ids) < 2:
        raise HTTPException(status_code=400, detail="At least 2 video IDs are required")

    videos = db.query(models.Video).filter(models.Video.id.in_(req.video_ids)).all()
    if len(videos) != len(req.video_ids):
        found_ids = {v.id for v in videos}
        missing = [vid for vid in req.video_ids if vid not in found_ids]
        raise HTTPException(status_code=404, detail=f"Videos not found: {missing}")

    for v in videos:
        if not os.path.isfile(str(v.path)):
            raise HTTPException(status_code=400, detail=f"File not found on disk for video {v.id}: {v.path}")

    video_by_id = {v.id: v for v in videos}
    ordered = [video_by_id[vid] for vid in req.video_ids]
    first_video = ordered[0]
    last_video = ordered[-1]

    year = str(last_video.recorded_at)[:4] if last_video.recorded_at else "unknown"
    output_path = os.path.join(RAW_DIR, year, req.output_filename)

    if os.path.exists(output_path):
        raise HTTPException(status_code=409, detail=f"Output file already exists: {output_path}")

    os.makedirs(os.path.dirname(output_path), exist_ok=True)

    try:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".txt", delete=False) as tf:
            list_path = tf.name
            for v in ordered:
                tf.write(f"file '{v.path}'\n")

        result = subprocess.run(
            ["ffmpeg", "-f", "concat", "-safe", "0", "-i", list_path, "-c", "copy", output_path],
            capture_output=True, text=True,
        )
        os.unlink(list_path)
        if result.returncode != 0:
            if os.path.exists(output_path):
                os.remove(output_path)
            raise HTTPException(status_code=500, detail=f"ffmpeg failed: {result.stderr[-2000:]}")
    except HTTPException:
        raise
    except Exception as exc:
        if os.path.exists(output_path):
            os.remove(output_path)
        raise HTTPException(status_code=500, detail=f"Concatenation error: {exc}") from exc

    all_segments: list[tuple[models.Video, list[models.TranscriptSegment]]] = []
    for v in ordered:
        segs = (
            db.query(models.TranscriptSegment)
            .filter(models.TranscriptSegment.video_id == v.id)
            .order_by(models.TranscriptSegment.segment_index)
            .all()
        )
        all_segments.append((v, segs))

    combined_transcript = "".join(
        seg.corrected_text or seg.original_text
        for _, segs in all_segments
        for seg in segs
    )

    total_duration: float | None = None
    if all(v.duration_sec is not None for v in ordered):
        total_duration = sum(float(v.duration_sec) for v in ordered)  # type: ignore[arg-type]

    new_video = models.Video(
        path=output_path,
        filename=req.output_filename,
        title=req.title if req.title is not None else parse_filename_title(req.output_filename),
        recorded_at=last_video.recorded_at,
        duration_sec=total_duration,
        transcript_text=combined_transcript,
        thumbnail_path=None,
    )
    # The joined video keeps every tag that any of its parts had.
    seen_tag_ids: set[int] = set()
    for v in ordered:
        for tag in v.tags:
            if tag.id not in seen_tag_ids:
                seen_tag_ids.add(tag.id)
                new_video.tags.append(tag)
    db.add(new_video)
    db.flush()

    thumbnail_src = Path(thumbnails_dir) / f"{first_video.id}.jpg"
    if thumbnail_src.is_file():
        thumbnail_dst = Path(thumbnails_dir) / f"{new_video.id}.jpg"
        try:
            shutil.copy2(str(thumbnail_src), str(thumbnail_dst))
            new_video.thumbnail_path = str(thumbnail_dst)
            # The first part starts the joined video, so a frame picked in it is at the same time.
            new_video.thumbnail_time_sec = first_video.thumbnail_time_sec
        except Exception as exc:
            logging.warning("Could not copy thumbnail for new video %d: %s", new_video.id, exc)

    db.commit()
    db.refresh(new_video)

    seg_index = 0
    offset_ms = 0
    for v, segs in all_segments:
        for seg in segs:
            db.add(models.TranscriptSegment(
                video_id=new_video.id,
                segment_index=seg_index,
                start_ms=seg.start_ms + offset_ms,
                end_ms=seg.end_ms + offset_ms,
                original_text=seg.original_text,
                corrected_text=seg.corrected_text,
            ))
            seg_index += 1
        offset_ms += round((v.duration_sec or 0) * 1000)
    db.commit()

    for v in ordered:
        vid_id = v.id
        vid_path = str(v.path)
        thumb_path = str(v.thumbnail_path) if v.thumbnail_path else None

        # Redirect the component video's known hash to the new concatenated video so that
        # if the original file reappears in new/ it is recognised as already processed.
        if v.file_hash:
            known = db.query(models.KnownFileHash).filter(
                models.KnownFileHash.file_hash == v.file_hash
            ).first()
            if known is not None:
                known.absorbed_into_video_id = new_video.id
                db.commit()

        db.query(models.TranscriptSegment).filter(models.TranscriptSegment.video_id == vid_id).delete()
        db.query(models.VideoSemanticIndex).filter(models.VideoSemanticIndex.video_id == vid_id).delete()
        db.query(models.ScanJob).filter(models.ScanJob.video_id == vid_id).update({"video_id": None})
        db.delete(v)
        db.commit()

        try:
            os.remove(vid_path)
        except OSError as exc:
            logging.warning("Could not delete video file %s: %s", vid_path, exc)

        if thumb_path and os.path.isfile(thumb_path):
            try:
                os.remove(thumb_path)
            except OSError as exc:
                logging.warning("Could not delete thumbnail %s: %s", thumb_path, exc)

    db.refresh(new_video)
    return new_video


# --- Transcript Segment Endpoints ---

@app.post("/transcript-segments/", response_model=schemas.TranscriptSegment)
def create_transcript_segment(segment: schemas.TranscriptSegmentCreate, db: Session = Depends(get_db)):
    db_segment = models.TranscriptSegment(**segment.model_dump())
    db.add(db_segment)
    db.commit()
    db.refresh(db_segment)
    return db_segment


@app.get("/transcript-segments/", response_model=list[schemas.TranscriptSegment])
def read_transcript_segments(skip: int = 0, limit: int = 100, db: Session = Depends(get_db)):
    segments = db.query(models.TranscriptSegment).offset(skip).limit(limit).all()
    return segments


@app.get("/transcript-segments/{segment_id}", response_model=schemas.TranscriptSegment)
def read_transcript_segment(segment_id: int, db: Session = Depends(get_db)):
    segment = db.query(models.TranscriptSegment).filter(models.TranscriptSegment.id == segment_id).first()
    if segment is None:
        raise HTTPException(status_code=404, detail="Transcript segment not found")
    return segment


@app.get("/videos/{video_id}/transcript-segments/", response_model=list[schemas.TranscriptSegment])
def read_video_transcript_segments(video_id: int, db: Session = Depends(get_db)):
    segments = db.query(models.TranscriptSegment).filter(models.TranscriptSegment.video_id == video_id).order_by(models.TranscriptSegment.segment_index).all()
    return segments


def _rebuild_transcript(video_id: int, db: Session) -> None:
    segments = (
        db.query(models.TranscriptSegment)
        .filter(models.TranscriptSegment.video_id == video_id)
        .order_by(models.TranscriptSegment.segment_index)
        .all()
    )
    transcript = "".join(seg.corrected_text or seg.original_text for seg in segments)
    db_video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if db_video is not None:
        db_video.transcript_text = transcript
        db.commit()


@app.patch("/transcript-segments/{segment_id}", response_model=schemas.TranscriptSegment)
def patch_transcript_segment(segment_id: int, segment: schemas.TranscriptSegmentPatch, db: Session = Depends(get_db)):
    db_segment = db.query(models.TranscriptSegment).filter(models.TranscriptSegment.id == segment_id).first()
    if db_segment is None:
        raise HTTPException(status_code=404, detail="Transcript segment not found")

    update_data = segment.model_dump(exclude_unset=True)
    if "corrected_text" in update_data and isinstance(update_data["corrected_text"], str):
        if update_data["corrected_text"] and not update_data["corrected_text"].startswith(" "):
            update_data["corrected_text"] = " " + update_data["corrected_text"]

    for key, value in update_data.items():
        setattr(db_segment, key, value)

    db.commit()
    db.refresh(db_segment)
    _rebuild_transcript(db_segment.video_id, db)
    return db_segment


@app.delete("/transcript-segments/{segment_id}")
def delete_transcript_segment(segment_id: int, db: Session = Depends(get_db)):
    db_segment = db.query(models.TranscriptSegment).filter(models.TranscriptSegment.id == segment_id).first()
    if db_segment is None:
        raise HTTPException(status_code=404, detail="Transcript segment not found")

    video_id = db_segment.video_id
    db.delete(db_segment)
    db.commit()
    _rebuild_transcript(video_id, db)
    return {"message": "Transcript segment deleted successfully"}

# --- Transcript Find & Replace ---
# Edits go into corrected_text, so the original transcription is always kept.

FIND_MAX_LEN = 200
FIND_RESULT_LIMIT = 500


def _find_pattern(req: schemas.TranscriptFindRequest) -> re.Pattern[str]:
    if not req.find.strip():
        raise HTTPException(status_code=422, detail="Search text cannot be empty")
    if len(req.find) > FIND_MAX_LEN:
        raise HTTPException(status_code=422, detail=f"Search text must be at most {FIND_MAX_LEN} characters")
    pattern = re.escape(req.find)
    if req.whole_word:
        # Lookarounds rather than \b, so phrases that start or end with punctuation still match.
        pattern = rf"(?<!\w){pattern}(?!\w)"
    return re.compile(pattern, 0 if req.match_case else re.IGNORECASE)


def _candidate_segments(req: schemas.TranscriptFindRequest, db: Session):
    """Segments whose current text might contain the search text (SQL LIKE prefilter, case-insensitive)."""
    escaped = req.find.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    current_text = func.coalesce(models.TranscriptSegment.corrected_text, models.TranscriptSegment.original_text)
    return (
        db.query(models.TranscriptSegment, models.Video)
        .join(models.Video, models.Video.id == models.TranscriptSegment.video_id)
        .filter(current_text.ilike(f"%{escaped}%", escape="\\"))
    )


@app.post("/transcripts/find", response_model=schemas.TranscriptFindResponse)
def find_in_transcripts(req: schemas.TranscriptFindRequest, db: Session = Depends(get_db)):
    pattern = _find_pattern(req)
    rows = (
        _candidate_segments(req, db)
        .order_by(models.Video.recorded_at.desc(), models.Video.id, models.TranscriptSegment.segment_index)
        .all()
    )
    matches: list[schemas.TranscriptMatch] = []
    total_segments = 0
    total_occurrences = 0
    for seg, video in rows:
        text = seg.corrected_text or seg.original_text
        spans = [m.span() for m in pattern.finditer(text)]
        if not spans:
            continue
        total_segments += 1
        total_occurrences += len(spans)
        if len(matches) < FIND_RESULT_LIMIT:
            matches.append(schemas.TranscriptMatch(
                segment_id=seg.id,
                video_id=video.id,
                video_title=_build_title(video),
                start_ms=seg.start_ms,
                text=text,
                spans=spans,
            ))
    return schemas.TranscriptFindResponse(
        matches=matches, total_segments=total_segments, total_occurrences=total_occurrences
    )


@app.post("/transcripts/replace", response_model=schemas.TranscriptReplaceResponse)
def replace_in_transcripts(req: schemas.TranscriptReplaceRequest, db: Session = Depends(get_db)):
    pattern = _find_pattern(req)
    if not req.segment_ids:
        return schemas.TranscriptReplaceResponse(segments_changed=0, videos_changed=0)
    segments = (
        db.query(models.TranscriptSegment)
        .filter(models.TranscriptSegment.id.in_(req.segment_ids))
        .all()
    )
    changed_videos: set[int] = set()
    segments_changed = 0
    for seg in segments:
        text = seg.corrected_text or seg.original_text
        # A function replacement, so backslashes in the replacement text are taken literally.
        new_text = pattern.sub(lambda _: req.replace, text)
        if new_text == text:
            continue
        # Back to the original wording means there is no correction any more.
        seg.corrected_text = None if new_text == seg.original_text else new_text
        segments_changed += 1
        changed_videos.add(seg.video_id)
    db.commit()
    for video_id in changed_videos:
        _rebuild_transcript(video_id, db)
    return schemas.TranscriptReplaceResponse(
        segments_changed=segments_changed, videos_changed=len(changed_videos)
    )


# --- Tag Endpoints ---

TAG_NAME_MAX_LEN = 50


def _normalize_tag_name(raw: str) -> str:
    name = " ".join(raw.split())
    if not name:
        raise HTTPException(status_code=422, detail="Tag name cannot be empty")
    if len(name) > TAG_NAME_MAX_LEN:
        raise HTTPException(status_code=422, detail=f"Tag name must be at most {TAG_NAME_MAX_LEN} characters")
    return name


def _validate_tag_color(color: str) -> str:
    if color not in models.TAG_COLORS:
        raise HTTPException(status_code=422, detail=f"Unknown tag color {color!r}; expected one of {', '.join(models.TAG_COLORS)}")
    return color


def _next_tag_color(db: Session) -> str:
    """The palette color used by the fewest tags (earliest in the palette on ties), so new tags look distinct."""
    usage = Counter(color for (color,) in db.query(models.Tag.color).all())
    return min(models.TAG_COLORS, key=lambda c: usage[c])


def _find_tag_by_name(name: str, db: Session) -> models.Tag | None:
    return db.query(models.Tag).filter(func.lower(models.Tag.name) == name.lower()).first()


def _get_video_or_404(video_id: int, db: Session) -> models.Video:
    video = db.query(models.Video).filter(models.Video.id == video_id).first()
    if video is None:
        raise HTTPException(status_code=404, detail="Video not found")
    return video


def _get_tag_or_404(tag_id: int, db: Session) -> models.Tag:
    tag = db.query(models.Tag).filter(models.Tag.id == tag_id).first()
    if tag is None:
        raise HTTPException(status_code=404, detail="Tag not found")
    return tag


@app.get("/tags", response_model=list[schemas.TagWithCount])
def list_tags(db: Session = Depends(get_db)):
    rows = (
        db.query(models.Tag, func.count(models.video_tags.c.video_id))
        .outerjoin(models.video_tags, models.video_tags.c.tag_id == models.Tag.id)
        .group_by(models.Tag.id)
        .order_by(func.lower(models.Tag.name))
        .all()
    )
    return [
        schemas.TagWithCount(id=tag.id, name=tag.name, color=tag.color, video_count=count)
        for tag, count in rows
    ]


@app.post("/tags", response_model=schemas.Tag, status_code=201)
def create_tag(req: schemas.TagCreate, db: Session = Depends(get_db)):
    name = _normalize_tag_name(req.name)
    if _find_tag_by_name(name, db) is not None:
        raise HTTPException(status_code=409, detail=f'Tag "{name}" already exists')
    color = _validate_tag_color(req.color) if req.color is not None else _next_tag_color(db)
    tag = models.Tag(name=name, color=color)
    db.add(tag)
    db.commit()
    db.refresh(tag)
    return tag


@app.patch("/tags/{tag_id}", response_model=schemas.Tag)
def update_tag(tag_id: int, req: schemas.TagPatch, db: Session = Depends(get_db)):
    tag = _get_tag_or_404(tag_id, db)
    if req.name is not None:
        name = _normalize_tag_name(req.name)
        existing = _find_tag_by_name(name, db)
        if existing is not None and existing.id != tag.id:
            raise HTTPException(status_code=409, detail=f'Tag "{name}" already exists')
        tag.name = name
    if req.color is not None:
        tag.color = _validate_tag_color(req.color)
    db.commit()
    db.refresh(tag)
    return tag


@app.delete("/tags/{tag_id}")
def delete_tag(tag_id: int, db: Session = Depends(get_db)):
    tag = _get_tag_or_404(tag_id, db)
    db.delete(tag)  # association rows are removed via the relationship
    db.commit()
    return {"message": "Tag deleted successfully"}


@app.post("/videos/{video_id}/tags", response_model=schemas.Video)
def add_video_tag(video_id: int, req: schemas.VideoTagAdd, db: Session = Depends(get_db)):
    video = _get_video_or_404(video_id, db)
    if req.tag_id is not None:
        tag = _get_tag_or_404(req.tag_id, db)
    elif req.name is not None:
        name = _normalize_tag_name(req.name)
        tag = _find_tag_by_name(name, db)
        if tag is None:
            tag = models.Tag(name=name, color=_next_tag_color(db))
            db.add(tag)
    else:
        raise HTTPException(status_code=422, detail="Provide either tag_id or name")

    if tag not in video.tags:
        video.tags.append(tag)
    db.commit()
    db.refresh(video)
    return video


@app.post("/videos/bulk-tags", response_model=list[schemas.Video])
def bulk_video_tags(req: schemas.BulkVideoTagRequest, db: Session = Depends(get_db)):
    """Apply or remove one tag across many videos in a single transaction; returns the updated videos."""
    video_ids = list(dict.fromkeys(req.video_ids))
    if not video_ids:
        raise HTTPException(status_code=422, detail="video_ids cannot be empty")
    videos = db.query(models.Video).filter(models.Video.id.in_(video_ids)).all()
    if len(videos) != len(video_ids):
        found = {v.id for v in videos}
        raise HTTPException(status_code=404, detail=f"Videos not found: {[i for i in video_ids if i not in found]}")

    if req.tag_id is not None:
        tag = _get_tag_or_404(req.tag_id, db)
    elif req.name is not None:
        name = _normalize_tag_name(req.name)
        tag = _find_tag_by_name(name, db)
        if tag is None:
            if req.remove:
                raise HTTPException(status_code=404, detail="Tag not found")
            tag = models.Tag(name=name, color=_next_tag_color(db))
            db.add(tag)
    else:
        raise HTTPException(status_code=422, detail="Provide either tag_id or name")

    for video in videos:
        if req.remove:
            video.tags = [t for t in video.tags if t.id != tag.id]
        elif tag not in video.tags:
            video.tags.append(tag)
    db.commit()

    by_id = {v.id: v for v in videos}
    for video in videos:
        db.refresh(video)
    return [by_id[i] for i in video_ids]


@app.delete("/videos/{video_id}/tags/{tag_id}", response_model=schemas.Video)
def remove_video_tag(video_id: int, tag_id: int, db: Session = Depends(get_db)):
    video = _get_video_or_404(video_id, db)
    video.tags = [t for t in video.tags if t.id != tag_id]
    db.commit()
    db.refresh(video)
    return video

# --- Semantic Map Endpoints ---

def _laid_out_rows(db: Session) -> dict[int, models.VideoSemanticIndex]:
    """Map rows with a 3D position. Rows without map_z predate the 3D map and await a layout run."""
    return {
        row.video_id: row
        for row in db.query(models.VideoSemanticIndex).filter(models.VideoSemanticIndex.map_z.isnot(None))
    }


def _videos_pending_layout(db: Session, laid_out: dict[int, models.VideoSemanticIndex]) -> int:
    """Videos with embedded transcript chunks that the map layout hasn't placed yet."""
    embedded_video_ids = {
        r[0] for r in current_chunk_embeddings(db, models.TranscriptChunk.video_id).distinct()
    }
    return len(embedded_video_ids - laid_out.keys())


@app.get("/semantic-map", response_model=list[schemas.SemanticMapPoint])
def read_semantic_map_points(db: Session = Depends(get_db)):
    """Every video the map layout has placed. Videos still awaiting layout are left
    out; /semantic-map/status reports how many."""
    laid_out = _laid_out_rows(db)
    videos = (
        db.query(models.Video)
        .filter(models.Video.id.in_(laid_out.keys()))
        .order_by(models.Video.recorded_at.desc())
        .all()
    )
    return [_to_semantic_map_point_from_index(video, laid_out[video.id]) for video in videos]


@app.get("/semantic-map/status", response_model=schemas.SemanticMapStatus)
def read_semantic_map_status(db: Session = Depends(get_db)):
    from datetime import datetime, timezone
    total_videos = db.query(models.Video).count()
    indexed_rows = db.query(models.VideoSemanticIndex).all()
    laid_out = {row.video_id: row for row in indexed_rows if row.map_z is not None}

    layout_in_progress = db.query(models.MapLayoutJob.id).filter(
        models.MapLayoutJob.status.in_(["pending", "processing"])
    ).first() is not None
    last_finished = (
        db.query(models.MapLayoutJob)
        .filter(models.MapLayoutJob.status.in_(["done", "error"]))
        .order_by(models.MapLayoutJob.id.desc())
        .first()
    )
    last_layout_error = (
        last_finished.error_message
        if last_finished is not None and last_finished.status == "error"
        else None
    )

    latest_indexed_at = None
    model_name = None
    index_version = None
    if indexed_rows:
        latest = max(
            indexed_rows,
            key=lambda row: row.indexed_at or datetime.fromtimestamp(0, tz=timezone.utc),
        )
        latest_indexed_at = latest.indexed_at if isinstance(latest.indexed_at, datetime) else None
        model_name = latest.embedding_model if isinstance(latest.embedding_model, str) else None
        index_version = latest.index_version if isinstance(latest.index_version, str) else None

    return schemas.SemanticMapStatus(
        total_videos=total_videos,
        mapped_videos=len(laid_out),
        pending_videos=_videos_pending_layout(db, laid_out),
        layout_in_progress=layout_in_progress,
        last_layout_error=last_layout_error,
        latest_indexed_at=latest_indexed_at,
        model_name=model_name,
        index_version=index_version,
    )


@app.post("/semantic-map/layout", response_model=schemas.MapLayoutJobStatus, status_code=202)
def post_map_layout(request: schemas.MapLayoutRequest, db: Session = Depends(get_db)):
    job = models.MapLayoutJob(mode=request.mode)
    db.add(job)
    db.commit()
    db.refresh(job)
    return job


@app.get("/semantic-map/layout/jobs", response_model=list[schemas.MapLayoutJobStatus])
def list_map_layout_jobs(skip: int = 0, limit: int = 20, db: Session = Depends(get_db)):
    return (
        db.query(models.MapLayoutJob)
        .order_by(models.MapLayoutJob.enqueued_at.desc())
        .offset(skip)
        .limit(limit)
        .all()
    )


@app.post("/semantic-map/search", response_model=list[schemas.SemanticSearchResult])
def search_semantic_map(request: schemas.SemanticSearchRequest, db: Session = Depends(get_db)):
    index_rows = db.query(models.VideoSemanticIndex).all()
    if not index_rows:
        raise HTTPException(status_code=503, detail="No videos are on the map yet. Run POST /semantic-map/layout first.")

    query_vec = embed_query(request.query)

    video_ids = [row.video_id for row in index_rows]
    videos = db.query(models.Video).filter(models.Video.id.in_(video_ids)).all()
    video_by_id = {v.id: v for v in videos}

    scored: list[tuple[float, models.VideoSemanticIndex]] = []
    for row in index_rows:
        doc_vec = decode_vector(row.embedding_json)
        if doc_vec is not None:
            scored.append((float(query_vec @ doc_vec), row))

    scored.sort(key=lambda x: x[0], reverse=True)

    results: list[schemas.SemanticSearchResult] = []
    for similarity, row in scored[: request.limit]:
        video = video_by_id.get(row.video_id)
        if video is None:
            continue
        summary_text = row.summary_text if isinstance(row.summary_text, str) else None
        results.append(schemas.SemanticSearchResult(
            video_id=video.id,
            similarity=similarity,
            title=_build_title(video),
            summary=summary_text or _build_summary(video),
            date=video.recorded_at if isinstance(video.recorded_at, str) else None,
            duration_sec=float(video.duration_sec) if isinstance(video.duration_sec, (int, float)) else None,
            thumbnail_url=_build_thumbnail_url(video),
            video_url=f"/videos/{video.id}",
        ))
    return results


# --- Scan Endpoints ---

@app.post("/scan", status_code=202)
def trigger_scan(db: Session = Depends(get_db)):
    """Walk new/ and raw/, create ScanJob records for new files. The worker picks them up."""
    from app.config import RAW_DIR
    SCAN_EXTENSIONS = frozenset({".mp4", ".mov", ".mts", ".mkv", ".avi", ".m4v", ".mpg", ".mpeg"})
    NEW_DIR = os.path.join(os.getenv("MEMORYVAULT_BASE", "/data"), "new")

    known_sources = {r[0] for r in db.query(models.ScanJob.source_path).all()}
    known_video_paths = {r[0] for r in db.query(models.Video.path).all()}
    new_jobs = []

    for scan_dir, needs_remux, raw_path_fn in [
        (NEW_DIR, 1, lambda p: None),
        (RAW_DIR, 0, lambda p: p),
    ]:
        if not os.path.isdir(scan_dir):
            continue
        for dirpath, _, filenames in os.walk(scan_dir):
            for fname in filenames:
                if fname.startswith("._"):
                    continue
                if Path(fname).suffix.lower() not in SCAN_EXTENSIONS:
                    continue
                full_path = os.path.join(dirpath, fname)
                if full_path in known_sources or full_path in known_video_paths:
                    continue
                new_jobs.append(models.ScanJob(
                    source_path=full_path,
                    raw_path=raw_path_fn(full_path),
                    needs_remux=needs_remux,
                    status="pending",
                ))

    for job in new_jobs:
        db.add(job)
    db.commit()
    return {"enqueued": len(new_jobs), "message": "Jobs queued; worker will pick them up"}


@app.get("/scan/status", response_model=schemas.ScanSummary)
def get_scan_status(db: Session = Depends(get_db)):
    counts = dict(
        db.query(models.ScanJob.status, func.count(models.ScanJob.id))
        .group_by(models.ScanJob.status)
        .all()
    )
    return schemas.ScanSummary(
        total=sum(counts.values()),
        active=sum(counts.get(s, 0) for s in SCAN_ACTIVE_STATUSES),
        pending=counts.get("pending", 0),
        ingesting=counts.get("ingesting", 0),
        queued=counts.get("queued", 0),
        transcribing=counts.get("transcribing", 0),
        done=counts.get("done", 0),
        duplicate=counts.get("duplicate", 0),
        error=counts.get("error", 0),
    )


@app.get("/scan/jobs", response_model=list[schemas.ScanJobStatus])
def list_scan_jobs(
    status: str | None = None,
    skip: int = 0,
    limit: int = 50,
    db: Session = Depends(get_db),
):
    query = db.query(models.ScanJob)
    if status:
        statuses = [s.strip() for s in status.split(",") if s.strip()]
        query = query.filter(models.ScanJob.status.in_(statuses))
    return query.order_by(models.ScanJob.enqueued_at.desc()).offset(skip).limit(limit).all()


@app.delete("/scan/jobs/{job_id}")
def delete_scan_job(job_id: int, db: Session = Depends(get_db)):
    job = db.query(models.ScanJob).filter(models.ScanJob.id == job_id).first()
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.status in ("ingesting", "transcribing"):
        raise HTTPException(status_code=409, detail="Cannot delete a job that is currently running")
    db.delete(job)
    db.commit()
    return {"message": "Deleted"}


@app.post("/scan/retry", status_code=202)
def retry_scan_errors(db: Session = Depends(get_db)):
    """Reset all error-status scan jobs to pending; the worker will pick them up."""
    jobs = db.query(models.ScanJob).filter(models.ScanJob.status == "error").all()
    for job in jobs:
        job.status = "pending"
        job.error_message = None
        job.started_at = None
        job.finished_at = None
    db.commit()
    return {"message": f"Requeued {len(jobs)} failed jobs"}


# --- Embedding Endpoints ---


@app.post("/embeddings/index", response_model=schemas.EmbeddingIndexResponse, status_code=202)
def trigger_embedding_index(
    request: schemas.EmbeddingIndexRequest = schemas.EmbeddingIndexRequest(),
    db: Session = Depends(get_db),
):
    """Create/reset EmbeddingJob records so the worker will pick them up."""
    if request.video_id is not None:
        video = db.query(models.Video).filter(
            models.Video.id == request.video_id
        ).first()
        if video is None:
            raise HTTPException(status_code=404, detail="Video not found")
        job = db.query(models.EmbeddingJob).filter(
            models.EmbeddingJob.video_id == request.video_id
        ).first()
        if job is None:
            job = models.EmbeddingJob(video_id=request.video_id, status="pending")
            db.add(job)
        else:
            job.status = "pending"
            job.error_message = None
        db.commit()
        return schemas.EmbeddingIndexResponse(enqueued=1, message="Embedding queued for 1 video")

    # Reset all existing jobs (including done) and create jobs for videos that have none
    jobs = db.query(models.EmbeddingJob).all()
    for job in jobs:
        job.status = "pending"
        job.error_message = None
        job.chunked_at = None
        job.embedded_at = None

    all_video_ids = {r[0] for r in db.query(models.Video.id).all()}
    existing_job_ids = {r[0] for r in db.query(models.EmbeddingJob.video_id).all()}
    for vid in all_video_ids - existing_job_ids:
        new_job = models.EmbeddingJob(video_id=vid, status="pending")
        db.add(new_job)
        jobs.append(new_job)
    db.commit()

    return schemas.EmbeddingIndexResponse(
        enqueued=len(jobs),
        message=f"Embedding queued for {len(jobs)} video(s)",
    )


@app.get("/embeddings/status", response_model=schemas.EmbeddingStatus)
def get_embedding_status(db: Session = Depends(get_db)):
    total_videos = db.query(models.Video).count()

    videos_with_chunks = (
        db.query(models.TranscriptChunk.video_id)
        .distinct()
        .count()
    )

    videos_with_any_chunks = {
        r[0] for r in db.query(models.TranscriptChunk.video_id).distinct().all()
    }
    videos_with_not_done = {
        r[0] for r in db.query(models.TranscriptChunk.video_id)
        .filter(models.TranscriptChunk.embedding_status != "done")
        .distinct()
        .all()
    }
    videos_fully_embedded = len(videos_with_any_chunks - videos_with_not_done)

    total_chunks = db.query(models.TranscriptChunk).count()
    embedded_chunks = (
        db.query(models.TranscriptChunk)
        .filter(models.TranscriptChunk.embedding_status == "done")
        .count()
    )
    pending_chunks = (
        db.query(models.TranscriptChunk)
        .filter(models.TranscriptChunk.embedding_status == "pending")
        .count()
    )
    error_chunks = (
        db.query(models.TranscriptChunk)
        .filter(models.TranscriptChunk.embedding_status == "error")
        .count()
    )

    # Get model name from the first embedded chunk
    first_embedded = (
        db.query(models.TranscriptChunk.embedding_model)
        .filter(models.TranscriptChunk.embedding_status == "done")
        .first()
    )
    model_name = first_embedded[0] if first_embedded else EMBEDDING_MODEL

    return schemas.EmbeddingStatus(
        total_videos=total_videos,
        videos_with_chunks=videos_with_chunks,
        videos_fully_embedded=videos_fully_embedded,
        total_chunks=total_chunks,
        embedded_chunks=embedded_chunks,
        pending_chunks=pending_chunks,
        error_chunks=error_chunks,
        embedding_model=model_name,
    )


@app.get("/embeddings/jobs", response_model=list[schemas.EmbeddingJobStatus])
def list_embedding_jobs(status: str | None = None, limit: int = 200, db: Session = Depends(get_db)):
    q = db.query(models.EmbeddingJob, models.Video.title, models.Video.filename).join(
        models.Video, models.EmbeddingJob.video_id == models.Video.id
    )
    if status:
        q = q.filter(models.EmbeddingJob.status == status)
    rows = q.order_by(models.EmbeddingJob.created_at.desc()).limit(limit).all()
    return [
        schemas.EmbeddingJobStatus(
            id=job.id,
            video_id=job.video_id,
            video_title=title,
            video_filename=filename,
            status=job.status,
            error_message=job.error_message,
            chunked_at=job.chunked_at,
            embedded_at=job.embedded_at,
            created_at=job.created_at,
            updated_at=job.updated_at,
        )
        for job, title, filename in rows
    ]


# --- RAG Endpoints ---

@app.post("/rag/ask", response_model=schemas.RagAnswer)
def rag_ask(request: schemas.RagAskRequest, db: Session = Depends(get_db)):
    from app.services.rag_service import ask
    from app.services.rag_retriever import ModelMismatchError
    from app.services.llm_client import OllamaUnavailableError  # noqa: PLC0415

    try:
        return ask(query=request.query, db=db, top_k=request.top_k)
    except ModelMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except OllamaUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail=(
                "The local AI model is not available. "
                "Make sure Ollama is running and the model is pulled. "
                f"Details: {exc}"
            ),
        )