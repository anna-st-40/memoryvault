from datetime import datetime
from pydantic import BaseModel, Field
from typing import Literal

class Tag(BaseModel):
    id: int
    name: str
    color: str

    class Config:
        from_attributes = True


class TagWithCount(Tag):
    video_count: int


class TagCreate(BaseModel):
    name: str
    color: str | None = None  # omitted: the least-used palette color is picked


class TagPatch(BaseModel):
    name: str | None = None
    color: str | None = None


class TranscriptFindRequest(BaseModel):
    find: str
    match_case: bool = False
    whole_word: bool = True


class TranscriptMatch(BaseModel):
    """One transcript segment containing the search text; `spans` are [start, end) offsets into `text`."""
    segment_id: int
    video_id: int
    video_title: str
    start_ms: int
    text: str
    spans: list[tuple[int, int]]


class TranscriptFindResponse(BaseModel):
    matches: list[TranscriptMatch]
    total_segments: int  # may exceed len(matches) when results are capped
    total_occurrences: int


class TranscriptReplaceRequest(TranscriptFindRequest):
    replace: str
    segment_ids: list[int]


class TranscriptReplaceResponse(BaseModel):
    segments_changed: int
    videos_changed: int


class VideoTagAdd(BaseModel):
    """Attach a tag to a video by id, or by name (creating the tag if it doesn't exist yet)."""
    tag_id: int | None = None
    name: str | None = None


class BulkVideoTagRequest(BaseModel):
    """Add a tag to (or remove it from) several videos at once. Identify the tag by id, or by name to add
    (creating it if needed)."""
    video_ids: list[int]
    tag_id: int | None = None
    name: str | None = None
    remove: bool = False


class VideoBase(BaseModel):
    path: str
    filename: str
    title: str | None = None
    recorded_at: str | None = None
    duration_sec: float | None = None
    transcript_text: str | None = None
    thumbnail_path: str | None = None


class VideoCreate(VideoBase):
    pass


class VideoPatch(BaseModel):
    path: str | None = None
    filename: str | None = None
    title: str | None = None
    recorded_at: str | None = None
    duration_sec: float | None = None
    transcript_text: str | None = None
    thumbnail_path: str | None = None


class Video(VideoBase):
    id: int
    thumbnail_time_sec: float | None = None
    transcript_status: Literal["ready", "queued", "processing", "failed"] = "ready"
    tags: list[Tag] = []
    created_at: datetime
    updated_at: datetime | None = None

    class Config:
        from_attributes = True


class VideoThumbnailSet(BaseModel):
    """Use the frame at time_sec (seconds from the start) as the video's thumbnail."""
    time_sec: float = Field(ge=0, allow_inf_nan=False)


class TranscriptSegmentBase(BaseModel):
    video_id: int
    segment_index: int
    start_ms: int
    end_ms: int
    original_text: str
    corrected_text: str | None = None


class TranscriptSegmentCreate(TranscriptSegmentBase):
    pass


class TranscriptSegmentPatch(BaseModel):
    corrected_text: str | None = None
    start_ms: int | None = None
    end_ms: int | None = None


class TranscriptSegment(TranscriptSegmentBase):
    id: int
    created_at: datetime
    updated_at: datetime | None = None

    class Config:
        from_attributes = True


class SemanticMapPoint(BaseModel):
    id: str
    x: float
    y: float
    z: float
    title: str
    summary: str
    date: str | None = None
    duration_sec: float | None = None
    thumbnail_url: str | None = None
    video_url: str | None = None
    cluster_label: str | None = None
    tags: list[Tag] = []


class MapLayoutRequest(BaseModel):
    mode: Literal["full", "incremental"] = "incremental"


class SemanticMapStatus(BaseModel):
    total_videos: int
    mapped_videos: int  # placed on the map
    pending_videos: int  # embedded but not placed yet; videos without transcripts never count
    layout_in_progress: bool  # a map layout job is pending or running
    last_layout_error: str | None = None  # set when the most recent finished layout job failed
    latest_indexed_at: datetime | None = None
    model_name: str | None = None
    index_version: str | None = None


class ScanJobStatus(BaseModel):
    id: int
    source_path: str
    raw_path: str | None = None
    needs_remux: bool
    status: str
    error_message: str | None = None
    video_id: int | None = None
    enqueued_at: datetime
    started_at: datetime | None = None
    ingested_at: datetime | None = None
    transcribe_started_at: datetime | None = None
    finished_at: datetime | None = None

    class Config:
        from_attributes = True


class ScanSummary(BaseModel):
    total: int
    active: int  # pending + ingesting + queued + transcribing
    pending: int
    ingesting: int
    queued: int
    transcribing: int
    done: int
    duplicate: int
    error: int


class ConcatenateRequest(BaseModel):
    video_ids: list[int]
    output_filename: str
    title: str | None = None


class MapLayoutJobStatus(BaseModel):
    id: int
    mode: str
    limit: int | None = None
    status: str
    error_message: str | None = None
    result_json: str | None = None
    enqueued_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None

    class Config:
        from_attributes = True


class SemanticSearchRequest(BaseModel):
    query: str
    limit: int = 10


class SemanticSearchResult(BaseModel):
    video_id: int
    similarity: float
    title: str
    summary: str
    date: str | None = None
    duration_sec: float | None = None
    thumbnail_url: str | None = None
    video_url: str | None = None

# ── RAG schemas ──────────────────────────────────────────────────────────────

class RagAskRequest(BaseModel):
    query: str
    top_k: int = 5


class RagCitation(BaseModel):
    chunk_id: int
    video_id: int
    video_title: str
    recorded_at: str | None = None
    start_ms: int
    end_ms: int
    snippet: str
    score: float
    thumbnail_url: str | None = None
    video_url: str
    collection: str
    duration_sec: float | None = None


class RagAnswer(BaseModel):
    answer: str
    citations: list[RagCitation]
    retrieved_chunk_count: int
    model: str
    embedding_model: str


# ── Embedding schemas ────────────────────────────────────────────────────────

class EmbeddingIndexRequest(BaseModel):
    video_id: int | None = None


class EmbeddingIndexResponse(BaseModel):
    enqueued: int
    message: str


class EmbeddingStatus(BaseModel):
    total_videos: int
    videos_with_chunks: int
    videos_fully_embedded: int
    total_chunks: int
    embedded_chunks: int
    pending_chunks: int
    error_chunks: int
    embedding_model: str | None = None


class EmbeddingJobStatus(BaseModel):
    id: int
    video_id: int
    video_title: str | None = None
    video_filename: str | None = None
    status: str
    error_message: str | None = None
    chunked_at: datetime | None = None
    embedded_at: datetime | None = None
    created_at: datetime
    updated_at: datetime | None = None


class RetranscribeJobStatus(BaseModel):
    id: int
    video_id: int
    video_title: str | None = None
    video_filename: str | None = None
    status: str
    error_message: str | None = None
    enqueued_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
