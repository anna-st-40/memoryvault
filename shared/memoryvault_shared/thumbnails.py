"""Video thumbnail rendering, shared by the worker (on ingest) and the backend
(when the user picks a frame)."""

import os
import subprocess
from pathlib import Path

from memoryvault_shared import models

# Where in the video the thumbnail is taken unless the user picked a frame.
DEFAULT_THUMBNAIL_TIME_SEC = 2.5


# How far before ts to start decoding when looking for the frame on screen at
# ts. Must be longer than the gap between two frames.
_FRAME_SEARCH_WINDOW_SEC = 1.0
# Slack for when ts is a frame's start time as a browser reports it: browsers
# round frame times to the microsecond, and ffmpeg parses ts to the
# microsecond, so the frame may appear to start just after ts. Well under the
# gap between frames even at 240 fps.
_FRAME_TIME_TOLERANCE_SEC = 0.0001


def generate_thumbnail(video_path: Path, output_path: Path, ts: float = DEFAULT_THUMBNAIL_TIME_SEC) -> None:
    """Render the frame on screen at timestamp ts as a JPEG thumbnail.

    That is the last frame starting at or before ts, the one a paused player
    shows. `ffmpeg -ss ts` alone would give the first frame starting at or
    after ts, often the next one. So decode a short stretch ending just after
    ts, keep only frames starting by ts (select), and write each one over the
    same file (-update), leaving the last. -t only bounds the decoding; the
    select filter makes the exact cut, on the frames' own timestamps, which
    after -ss count from the seek point. fps_mode passthrough stops ffmpeg
    from dropping or repeating frames of variable frame rate video.

    The frame is 640 px wide with square pixels at the video's display aspect
    ratio (after ffmpeg applies rotation metadata). Sizing by DAR rather than
    the stored pixel size matters for anamorphic footage (e.g. 1440x1080 shown
    as 16:9), which would otherwise come out squeezed, since browsers ignore a
    JPEG's pixel aspect. The UI letterboxes it with object-contain. Written to
    a temp file first so a failed run never leaves a broken thumbnail behind.
    """
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_name(f".{output_path.stem}.tmp{output_path.suffix}")
    start = max(0.0, ts - _FRAME_SEARCH_WINDOW_SEC)
    last_frame_start = ts - start + _FRAME_TIME_TOLERANCE_SEC
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-ss", f"{start:.6f}", "-t", f"{last_frame_start + 0.25:.6f}", "-i", str(video_path),
             "-map", "0:v:0", "-fps_mode", "passthrough",
             # eq(n,0): a video's first frame can start a little after 0, but
             # it is what a player shows at 0.
             "-vf", f"select='lte(t,{last_frame_start:.6f})+eq(n,0)',scale=640:trunc(640/dar/2)*2,setsar=1",
             "-q:v", "2", "-update", "1", str(tmp_path)],
            check=True, capture_output=True,
        )
        if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            raise RuntimeError(f"ffmpeg produced no frame at {ts}s")
        os.replace(tmp_path, output_path)
    finally:
        tmp_path.unlink(missing_ok=True)


def thumbnail_version_query(video: models.Video) -> str:
    """Query string for a thumbnail URL that changes when the user picks a new
    frame, so browsers don't keep showing the old image from their cache."""
    if video.thumbnail_time_sec is None:
        return ""
    return f"?t={video.thumbnail_time_sec}"
