import type { SemanticMapPoint, SemanticMapStatus, Tag } from './types';

const API_BASE_URL = process.env.API_URL || 'http://backend:8000';
const DEFAULT_SEMANTIC_MAP_ENDPOINT = process.env.SEMANTIC_MAP_ENDPOINT || '/semantic-map';
const SEMANTIC_MAP_STATUS_ENDPOINT = '/semantic-map/status';

export type SemanticMapFetch = (
    input: string,
    init?: RequestInit
) => Promise<Response>;

interface GetSemanticMapPointsOptions {
    fetcher?: SemanticMapFetch;
    endpoint?: string;
    signal?: AbortSignal;
}

type RawSemanticMapPoint = {
    id?: string | number | null;
    x?: number | string | null;
    y?: number | string | null;
    z?: number | string | null;
    title?: string | null;
    summary?: string | null;
    date?: string | null;
    durationSec?: number | string | null;
    duration_sec?: number | string | null;
    thumbnailUrl?: string | null;
    thumbnail_url?: string | null;
    videoUrl?: string | null;
    video_url?: string | null;
    clusterLabel?: string | null;
    cluster_label?: string | null;
    tags?: unknown;
};

function toNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }

    return null;
}

function toNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }

    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function toTags(value: unknown): Tag[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.flatMap((raw) => {
        const tag = raw as Partial<Tag> | null;
        if (typeof tag?.id !== 'number' || typeof tag.name !== 'string') {
            return [];
        }
        return [{ id: tag.id, name: tag.name, color: typeof tag.color === 'string' ? tag.color : 'grey' }];
    });
}

function resolveApiUrl(pathOrUrl: string | null): string | null {
    if (!pathOrUrl) {
        return null;
    }

    if (/^https?:\/\//i.test(pathOrUrl)) {
        return pathOrUrl;
    }

    if (pathOrUrl.startsWith('/')) {
        return `/api${pathOrUrl}`;
    }

    return `/api/${pathOrUrl}`;
}

function adaptPoint(raw: RawSemanticMapPoint): SemanticMapPoint | null {
    const x = toNumber(raw.x);
    const y = toNumber(raw.y);
    const id = toNonEmptyString(raw.id == null ? null : String(raw.id));

    if (x == null || y == null || !id) {
        return null;
    }

    return {
        id,
        x,
        y,
        z: toNumber(raw.z) ?? 0,
        title: toNonEmptyString(raw.title) || `Video ${id}`,
        summary: toNonEmptyString(raw.summary) || '',
        date: toNonEmptyString(raw.date),
        durationSec: toNumber(raw.durationSec) ?? toNumber(raw.duration_sec),
        thumbnailUrl: resolveApiUrl(toNonEmptyString(raw.thumbnailUrl) || toNonEmptyString(raw.thumbnail_url)),
        videoUrl: resolveApiUrl(toNonEmptyString(raw.videoUrl) || toNonEmptyString(raw.video_url)),
        clusterLabel: toNonEmptyString(raw.clusterLabel) || toNonEmptyString(raw.cluster_label),
        tags: toTags(raw.tags),
    };
}

export async function getSemanticMapPoints(
    options: GetSemanticMapPointsOptions = {}
): Promise<SemanticMapPoint[]> {
    const {
        fetcher = fetch,
        endpoint = DEFAULT_SEMANTIC_MAP_ENDPOINT,
        signal,
    } = options;

    const response = await fetcher(`${API_BASE_URL}${endpoint}`, {
        method: 'GET',
        headers: {
            Accept: 'application/json',
        },
        signal,
        cache: 'no-store',
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Semantic map request failed (${response.status}): ${errorText}`);
    }

    const payload = (await response.json()) as unknown;

    if (!Array.isArray(payload)) {
        throw new Error('Semantic map response must be an array of points.');
    }

    return payload
        .map((point) => adaptPoint(point as RawSemanticMapPoint))
        .filter((point): point is SemanticMapPoint => point !== null);
}

/** Server-side: how many videos are on the map and how many are still waiting for a layout run. */
export async function getSemanticMapStatusServer(
    fetcher: SemanticMapFetch = fetch
): Promise<SemanticMapStatus> {
    const response = await fetcher(`${API_BASE_URL}${SEMANTIC_MAP_STATUS_ENDPOINT}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Semantic map status request failed (${response.status}): ${errorText}`);
    }

    return (await response.json()) as SemanticMapStatus;
}
