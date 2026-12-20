/**
 * TypeScript types matching backend schemas
 * Based on backend/schemas.py and backend/models.py
 */

export interface Tag {
    id: number;
    name: string;
    /** Palette key, see lib/tag-colors.ts */
    color: string;
}

export interface TagWithCount extends Tag {
    video_count: number;
}

/** A transcript segment containing the search text; `spans` are [start, end) offsets into `text`. */
export interface TranscriptMatch {
    segment_id: number;
    video_id: number;
    video_title: string;
    start_ms: number;
    text: string;
    spans: [number, number][];
}

export interface TranscriptFindResult {
    matches: TranscriptMatch[];
    /** Can exceed matches.length when the backend caps results. */
    total_segments: number;
    total_occurrences: number;
}

export interface FindOptions {
    match_case: boolean;
    whole_word: boolean;
}

export interface Video {
    id: number;
    path: string;
    filename: string;
    title: string | null;
    recorded_at: string | null;
    duration_sec: number | null;
    transcript_text: string | null;
    thumbnail_path: string | null;
    /** Seconds into the video the user picked the thumbnail frame from; null = the default frame. */
    thumbnail_time_sec: number | null;
    /** 'queued': in the library, waiting its turn; 'processing': being transcribed now. */
    transcript_status: 'ready' | 'queued' | 'processing' | 'failed';
    tags: Tag[];
    created_at: string;
    updated_at: string | null;
}

export interface VideoCreate {
    path: string;
    filename: string;
    title?: string | null;
    recorded_at?: string | null;
    duration_sec?: number | null;
    transcript_text?: string | null;
    thumbnail_path?: string | null;
}

export interface VideoUpdate {
    path?: string | null;
    filename?: string | null;
    title?: string | null;
    recorded_at?: string | null;
    duration_sec?: number | null;
    transcript_text?: string | null;
    thumbnail_path?: string | null;
}

export interface TranscriptSegment {
    id: number;
    video_id: number;
    segment_index: number;
    start_ms: number;
    end_ms: number;
    original_text: string;
    corrected_text: string | null;
    created_at: string;
    updated_at: string | null;
}

export interface TranscriptSegmentCreate {
    video_id: number;
    segment_index: number;
    start_ms: number;
    end_ms: number;
    original_text: string;
    corrected_text?: string | null;
}

export interface TranscriptSegmentPatch {
    corrected_text?: string | null;
    start_ms?: number | null;
    end_ms?: number | null;
}

export interface SemanticMapStatus {
    total_videos: number;
    mapped_videos: number;
    /** Embedded but not placed on the map yet. */
    pending_videos: number;
    /** A map layout job is pending or running. */
    layout_in_progress: boolean;
    /** Set when the most recent finished layout job failed. */
    last_layout_error: string | null;
}

export interface SemanticMapPoint {
    id: string;
    x: number;
    y: number;
    z: number;
    title: string;
    summary: string;
    date?: string | null;
    durationSec?: number | null;
    thumbnailUrl?: string | null;
    videoUrl?: string | null;
    clusterLabel?: string | null;
    tags: Tag[];
}

export interface ScanJob {
    id: number;
    source_path: string;
    raw_path: string | null;
    needs_remux: boolean;
    status: string;
    error_message: string | null;
    video_id: number | null;
    enqueued_at: string;
    /** Ingest: started_at → ingested_at. */
    started_at: string | null;
    /** Waiting for transcription: ingested_at → transcribe_started_at. */
    ingested_at: string | null;
    /** Transcription: transcribe_started_at → finished_at. */
    transcribe_started_at: string | null;
    finished_at: string | null;
}

export interface ScanSummary {
    total: number;
    /** pending + ingesting + queued + transcribing */
    active: number;
    pending: number;
    ingesting: number;
    queued: number;
    transcribing: number;
    done: number;
    duplicate: number;
    error: number;
}

export interface SemanticSearchResult {
    video_id: number;
    similarity: number;
    title: string;
    summary: string;
    date: string | null;
    duration_sec: number | null;
    thumbnail_url: string | null;
    video_url: string | null;
}

// --- RAG types ---

export interface RagCitation {
    chunk_id: number;
    video_id: number;
    video_title: string;
    recorded_at: string | null;
    start_ms: number;
    end_ms: number;
    snippet: string;
    score: number;
    thumbnail_url: string | null;
    video_url: string;
    collection: string;
    duration_sec: number | null;
}

export interface RagAnswer {
    answer: string;
    citations: RagCitation[];
    retrieved_chunk_count: number;
    model: string;
    embedding_model: string;
}

// --- Embedding types ---

export interface EmbeddingStatus {
    total_videos: number;
    videos_with_chunks: number;
    videos_fully_embedded: number;
    total_chunks: number;
    embedded_chunks: number;
    pending_chunks: number;
    error_chunks: number;
    embedding_model: string | null;
}

export interface EmbeddingJobStatus {
    id: number;
    video_id: number;
    video_title: string | null;
    video_filename: string | null;
    status: string;
    error_message: string | null;
    chunked_at: string | null;
    embedded_at: string | null;
    created_at: string;
    updated_at: string | null;
}

export interface RetranscribeJobStatus {
    id: number;
    video_id: number;
    video_title: string | null;
    video_filename: string | null;
    status: string;
    error_message: string | null;
    enqueued_at: string;
    started_at: string | null;
    finished_at: string | null;
}
