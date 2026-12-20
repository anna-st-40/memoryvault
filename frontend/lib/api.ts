/**
 * API client for MemoryVault backend
 * Typed fetch wrappers for all backend endpoints
 */

import type {
    Video,
    VideoCreate,
    VideoUpdate,
    TranscriptSegment,
    TranscriptSegmentCreate,
    TranscriptSegmentPatch,
    ScanJob,
    ScanSummary,
    SemanticSearchResult,
    SemanticMapStatus,
    RagAnswer,
    EmbeddingStatus,
    EmbeddingJobStatus,
    RetranscribeJobStatus,
    Tag,
    TagWithCount,
    FindOptions,
    TranscriptFindResult,
} from './types';

const API_BASE_URL = '/api';

/**
 * Generic fetch wrapper with error handling
 */
async function apiFetch<T>(
    endpoint: string,
    options?: RequestInit
): Promise<T> {
    const url = `${API_BASE_URL}${endpoint}`;

    try {
        const response = await fetch(url, {
            ...options,
            headers: {
                'Content-Type': 'application/json',
                ...options?.headers,
            },
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`API Error (${response.status}): ${errorText}`);
        }

        return await response.json();
    } catch (error) {
        console.error(`API fetch error for ${endpoint}:`, error);
        throw error;
    }
}

// --- Video Endpoints ---

export async function getVideos(params?: {
    skip?: number;
    limit?: number;
}): Promise<Video[]> {
    const queryParams = new URLSearchParams();
    if (params?.skip !== undefined) queryParams.set('skip', String(params.skip));
    if (params?.limit !== undefined) queryParams.set('limit', String(params.limit));

    const query = queryParams.toString();
    return apiFetch<Video[]>(`/videos/${query ? `?${query}` : ''}`);
}

export async function getVideo(videoId: number): Promise<Video> {
    return apiFetch<Video>(`/videos/${videoId}`);
}

export async function createVideo(video: VideoCreate): Promise<Video> {
    return apiFetch<Video>('/videos/', {
        method: 'POST',
        body: JSON.stringify(video),
    });
}

export async function updateVideo(
    videoId: number,
    video: VideoUpdate
): Promise<Video> {
    return apiFetch<Video>(`/videos/${videoId}`, {
        method: 'PATCH',
        body: JSON.stringify(video),
    });
}

export async function deleteVideo(videoId: number): Promise<{ message: string }> {
    return apiFetch<{ message: string }>(`/videos/${videoId}`, {
        method: 'DELETE',
    });
}

/** Use the frame at timeSec as the video's thumbnail; returns the updated video. */
export async function setVideoThumbnail(videoId: number, timeSec: number): Promise<Video> {
    return apiFetch<Video>(`/videos/${videoId}/thumbnail`, {
        method: 'PUT',
        body: JSON.stringify({ time_sec: timeSec }),
    });
}

/**
 * The video's thumbnail image. The query changes with the picked frame, so a
 * browser that cached the old image loads the new one.
 */
export function videoThumbnailUrl(video: Pick<Video, 'id' | 'thumbnail_time_sec'>): string {
    const version = video.thumbnail_time_sec == null ? '' : `?t=${video.thumbnail_time_sec}`;
    return `${API_BASE_URL}/thumbnails/${video.id}.jpg${version}`;
}

export async function retranscribeVideo(videoId: number): Promise<RetranscribeJobStatus> {
    return apiFetch<RetranscribeJobStatus>(`/videos/${videoId}/retranscribe`, {
        method: 'POST',
    });
}

export async function getRetranscribeJob(jobId: number): Promise<RetranscribeJobStatus> {
    return apiFetch<RetranscribeJobStatus>(`/retranscribe/jobs/${jobId}`);
}

export async function getRetranscribeJobs(params?: { status?: string; limit?: number }): Promise<RetranscribeJobStatus[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit != null) query.set('limit', String(params.limit));
    const qs = query.size ? '?' + query : '';
    return apiFetch<RetranscribeJobStatus[]>(`/retranscribe/jobs${qs}`);
}

export async function concatenateVideos(
    videoIds: number[],
    outputFilename: string,
    title?: string,
): Promise<Video> {
    return apiFetch<Video>('/videos/concatenate', {
        method: 'POST',
        body: JSON.stringify({ video_ids: videoIds, output_filename: outputFilename, title: title || null }),
    });
}

export async function getVideoTranscriptSegments(
    videoId: number
): Promise<TranscriptSegment[]> {
    return apiFetch<TranscriptSegment[]>(`/videos/${videoId}/transcript-segments/`);
}

// --- Tag Endpoints ---

export async function getTags(): Promise<TagWithCount[]> {
    return apiFetch<TagWithCount[]>('/tags');
}

/** Creates a tag; without a color the backend picks the least-used one. */
export async function createTag(name: string, color?: string): Promise<Tag> {
    return apiFetch<Tag>('/tags', { method: 'POST', body: JSON.stringify({ name, color }) });
}

export async function updateTag(tagId: number, patch: { name?: string; color?: string }): Promise<Tag> {
    return apiFetch<Tag>(`/tags/${tagId}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function deleteTag(tagId: number): Promise<{ message: string }> {
    return apiFetch<{ message: string }>(`/tags/${tagId}`, { method: 'DELETE' });
}

/** Attach a tag by name, creating it if it doesn't exist yet. Returns the updated video. */
export async function addVideoTag(videoId: number, name: string): Promise<Video> {
    return apiFetch<Video>(`/videos/${videoId}/tags`, { method: 'POST', body: JSON.stringify({ name }) });
}

/** Add a tag (by id, or by name, creating it if needed) to several videos, or remove it from them. */
export async function bulkTagVideos(
    videoIds: number[],
    tag: { tagId: number } | { name: string },
    remove = false,
): Promise<Video[]> {
    const body = 'tagId' in tag
        ? { video_ids: videoIds, tag_id: tag.tagId, remove }
        : { video_ids: videoIds, name: tag.name, remove };
    return apiFetch<Video[]>('/videos/bulk-tags', { method: 'POST', body: JSON.stringify(body) });
}

export async function removeVideoTag(videoId: number, tagId: number): Promise<Video> {
    return apiFetch<Video>(`/videos/${videoId}/tags/${tagId}`, { method: 'DELETE' });
}

// --- Transcript Find & Replace ---

export async function findInTranscripts(find: string, options: FindOptions): Promise<TranscriptFindResult> {
    return apiFetch<TranscriptFindResult>('/transcripts/find', {
        method: 'POST',
        body: JSON.stringify({ find, ...options }),
    });
}

/** Replace in the given segments only; edits are saved as corrections, keeping the original text. */
export async function replaceInTranscripts(
    find: string,
    replace: string,
    options: FindOptions,
    segmentIds: number[],
): Promise<{ segments_changed: number; videos_changed: number }> {
    return apiFetch('/transcripts/replace', {
        method: 'POST',
        body: JSON.stringify({ find, replace, ...options, segment_ids: segmentIds }),
    });
}

// --- Scan Endpoints ---

export async function triggerScan(): Promise<{ enqueued: number; message: string }> {
    return apiFetch<{ enqueued: number; message: string }>('/scan', { method: 'POST' });
}

export async function getScanStatus(): Promise<ScanSummary> {
    return apiFetch<ScanSummary>('/scan/status');
}

export async function getScanJobs(params?: { status?: string; limit?: number }): Promise<ScanJob[]> {
    const queryParams = new URLSearchParams();
    if (params?.status) queryParams.set('status', params.status);
    if (params?.limit !== undefined) queryParams.set('limit', String(params.limit));
    const query = queryParams.toString();
    return apiFetch<ScanJob[]>(`/scan/jobs${query ? `?${query}` : ''}`);
}

export async function deleteScanJob(jobId: number): Promise<{ message: string }> {
    return apiFetch<{ message: string }>(`/scan/jobs/${jobId}`, { method: 'DELETE' });
}

export async function retryScanErrors(): Promise<{ message: string }> {
    return apiFetch<{ message: string }>('/scan/retry', { method: 'POST' });
}

// --- Semantic Map Endpoints ---

export interface MapLayoutJobStatus {
    id: number;
    mode: string;
    limit: number | null;
    status: string;
    error_message: string | null;
    result_json: string | null;
    enqueued_at: string;
    started_at: string | null;
    finished_at: string | null;
}

export async function triggerMapLayout(mode: 'full' | 'incremental' = 'full'): Promise<MapLayoutJobStatus> {
    return apiFetch<MapLayoutJobStatus>('/semantic-map/layout', {
        method: 'POST',
        body: JSON.stringify({ mode }),
    });
}

export async function getSemanticMapStatus(): Promise<SemanticMapStatus> {
    return apiFetch<SemanticMapStatus>('/semantic-map/status');
}

export async function getMapLayoutJobs(): Promise<MapLayoutJobStatus[]> {
    return apiFetch<MapLayoutJobStatus[]>('/semantic-map/layout/jobs');
}

export async function semanticSearch(query: string, limit = 10): Promise<SemanticSearchResult[]> {
    return apiFetch<SemanticSearchResult[]>('/semantic-map/search', {
        method: 'POST',
        body: JSON.stringify({ query, limit }),
    });
}

// --- Transcript Segment Endpoints ---

export async function getTranscriptSegments(params?: {
    skip?: number;
    limit?: number;
}): Promise<TranscriptSegment[]> {
    const queryParams = new URLSearchParams();
    if (params?.skip !== undefined) queryParams.set('skip', String(params.skip));
    if (params?.limit !== undefined) queryParams.set('limit', String(params.limit));

    const query = queryParams.toString();
    return apiFetch<TranscriptSegment[]>(`/transcript-segments/${query ? `?${query}` : ''}`);
}

export async function getTranscriptSegment(
    segmentId: number
): Promise<TranscriptSegment> {
    return apiFetch<TranscriptSegment>(`/transcript-segments/${segmentId}`);
}

export async function createTranscriptSegment(
    segment: TranscriptSegmentCreate
): Promise<TranscriptSegment> {
    return apiFetch<TranscriptSegment>('/transcript-segments/', {
        method: 'POST',
        body: JSON.stringify(segment),
    });
}

export async function updateTranscriptSegment(
    segmentId: number,
    patch: TranscriptSegmentPatch
): Promise<TranscriptSegment> {
    return apiFetch<TranscriptSegment>(`/transcript-segments/${segmentId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
    });
}

export async function deleteTranscriptSegment(
    segmentId: number
): Promise<{ message: string }> {
    return apiFetch<{ message: string }>(`/transcript-segments/${segmentId}`, {
        method: 'DELETE',
    });
}

// --- RAG Endpoints ---

export async function askMemories(
    query: string,
    top_k: number = 5
): Promise<RagAnswer> {
    return apiFetch<RagAnswer>('/rag/ask', {
        method: 'POST',
        body: JSON.stringify({ query, top_k }),
    });
}

// --- Embedding Endpoints ---

export async function getEmbeddingStatus(): Promise<EmbeddingStatus> {
    return apiFetch<EmbeddingStatus>('/embeddings/status');
}

export async function triggerEmbeddingIndex(
    videoId?: number
): Promise<{ enqueued: number; message: string }> {
    return apiFetch<{ enqueued: number; message: string }>('/embeddings/index', {
        method: 'POST',
        body: JSON.stringify(videoId !== undefined ? { video_id: videoId } : {}),
    });
}

export async function getEmbeddingJobs(params?: { status?: string; limit?: number }): Promise<EmbeddingJobStatus[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit != null) query.set('limit', String(params.limit));
    const qs = query.size ? '?' + query : '';
    return apiFetch<EmbeddingJobStatus[]>(`/embeddings/jobs${qs}`);
}
