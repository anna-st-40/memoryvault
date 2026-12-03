import type { SemanticMapPoint } from './types';
import { tagColor } from './tag-colors';

export type MapColorMode = 'cluster' | 'tag';

export interface MapLegendEntry {
    /** Stable key: the cluster label, `tag:<id>`, or one of the NONE keys. */
    key: string;
    label: string;
    color: string;
    count: number;
}

export interface MapColoring {
    legend: MapLegendEntry[];
    /** Legend keys each point belongs to, in legend order. The first one is its default color. */
    keysByPointId: Map<string, string[]>;
}

export const UNCLUSTERED_KEY = '__unclustered__';
export const UNTAGGED_KEY = '__untagged__';
const NONE_COLOR = '#9ca3af';

// Spread around the color wheel in an order that keeps neighbors apart (Material 400 shades,
// the same family as the tag palette).
const CLUSTER_PALETTE = [
    '#42a5f5', '#ffa726', '#66bb6a', '#ec407a', '#7e57c2', '#26a69a',
    '#ffca28', '#ef5350', '#5c6bc0', '#9ccc65', '#8d6e63', '#26c6da',
];

function clusterColor(index: number): string {
    if (index < CLUSTER_PALETTE.length) {
        return CLUSTER_PALETTE[index];
    }
    // Golden-angle hues for anything past the palette, so extra clusters stay distinct.
    const hue = Math.round((index * 137.508) % 360);
    return `hsl(${hue}, 60%, 55%)`;
}

/** "Cluster 10" sorts after "Cluster 2". */
function compareLabels(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function byCluster(points: SemanticMapPoint[]): MapColoring {
    const counts = new Map<string, number>();
    for (const point of points) {
        const key = point.clusterLabel || UNCLUSTERED_KEY;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    const labels = [...counts.keys()].filter((key) => key !== UNCLUSTERED_KEY).sort(compareLabels);
    const legend: MapLegendEntry[] = labels.map((label, index) => ({
        key: label,
        label,
        color: clusterColor(index),
        count: counts.get(label)!,
    }));
    if (counts.has(UNCLUSTERED_KEY)) {
        legend.push({ key: UNCLUSTERED_KEY, label: 'Unclustered', color: NONE_COLOR, count: counts.get(UNCLUSTERED_KEY)! });
    }

    const keysByPointId = new Map(points.map((point) => [point.id, [point.clusterLabel || UNCLUSTERED_KEY]]));
    return { legend, keysByPointId };
}

function byTag(points: SemanticMapPoint[]): MapColoring {
    const entries = new Map<string, MapLegendEntry>();
    let untagged = 0;
    for (const point of points) {
        if (point.tags.length === 0) {
            untagged += 1;
        }
        for (const tag of point.tags) {
            const key = `tag:${tag.id}`;
            const entry = entries.get(key);
            if (entry) {
                entry.count += 1;
            } else {
                entries.set(key, { key, label: tag.name, color: tagColor(tag.color).hex, count: 1 });
            }
        }
    }

    // Most-used tags first; a video with several tags takes the color of its most-used one.
    const legend = [...entries.values()].sort((a, b) => b.count - a.count || compareLabels(a.label, b.label));
    if (untagged > 0) {
        legend.push({ key: UNTAGGED_KEY, label: 'Untagged', color: NONE_COLOR, count: untagged });
    }

    const rank = new Map(legend.map((entry, index) => [entry.key, index]));
    const keysByPointId = new Map(points.map((point) => {
        const keys = point.tags.length === 0
            ? [UNTAGGED_KEY]
            : point.tags.map((tag) => `tag:${tag.id}`).sort((a, b) => rank.get(a)! - rank.get(b)!);
        return [point.id, keys];
    }));
    return { legend, keysByPointId };
}

export function computeMapColoring(points: SemanticMapPoint[], mode: MapColorMode): MapColoring {
    return mode === 'tag' ? byTag(points) : byCluster(points);
}
