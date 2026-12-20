import type { SemanticMapPoint } from './types';
import { tagColor } from './tag-colors';
import { parseRecordedAt } from './dates';

export type MapColorMode = 'cluster' | 'tag' | 'date';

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
    /** Per-point colors that override the legend color (the date gradient colors each point by its own date). */
    colorByPointId?: Map<string, string>;
}

export const UNCLUSTERED_KEY = '__unclustered__';
export const UNTAGGED_KEY = '__untagged__';
export const UNDATED_KEY = '__undated__';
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

// Oldest to newest: amber through coral and magenta to violet-blue. Lightness falls steadily along
// the way, so the order still reads without relying on hue. Each mode gets its own steps: the ends
// stop short of the surface so even the faintest point keeps >= 2:1 contrast against it.
// (Generated in OKLCH: light L 0.77→0.45, dark L 0.86→0.58, hue 72°→-78° through magenta.)
const DATE_RAMP_LIGHT = [
    '#f3a00c', '#f7852a', '#f36c4c', '#e7576a', '#d34885',
    '#b93f9c', '#993aaf', '#7538bb', '#4c36be',
];
const DATE_RAMP_DARK = [
    '#ffc927', '#ffb461', '#fe9f71', '#fe8880', '#fd6c98',
    '#e364b7', '#c262d1', '#9962e1', '#6965e6',
];

/** Year spans a date bucket may cover, smallest first; the first that keeps the legend short wins. */
const YEAR_SPANS = [1, 2, 5, 10, 20, 50, 100];
const MAX_DATE_BUCKETS = 10;

function hexToRgb(hex: string): [number, number, number] {
    const value = Number.parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The ramp's color at t in [0, 1], interpolated between its neighboring steps. */
function rampColor(ramp: string[], t: number): string {
    const position = Math.min(Math.max(t, 0), 1) * (ramp.length - 1);
    const index = Math.min(Math.floor(position), ramp.length - 2);
    const fraction = position - index;
    const from = hexToRgb(ramp[index]);
    const to = hexToRgb(ramp[index + 1]);
    const channel = (i: number) => Math.round(from[i] + (to[i] - from[i]) * fraction).toString(16).padStart(2, '0');
    return `#${channel(0)}${channel(1)}${channel(2)}`;
}

function byDate(points: SemanticMapPoint[], isDark: boolean): MapColoring {
    const ramp = isDark ? DATE_RAMP_DARK : DATE_RAMP_LIGHT;
    const times = new Map<string, number>();
    for (const point of points) {
        const time = parseRecordedAt(point.date)?.getTime();
        if (time != null) {
            times.set(point.id, time);
        }
    }

    const keysByPointId = new Map<string, string[]>();
    const colorByPointId = new Map<string, string>();
    const legend: MapLegendEntry[] = [];

    if (times.size > 0) {
        const values = [...times.values()];
        const min = Math.min(...values);
        const max = Math.max(...values);
        // Linear in time, so gaps in the archive show as jumps in color.
        const toT = (time: number) => (max === min ? 1 : (time - min) / (max - min));

        const minYear = new Date(min).getFullYear();
        const maxYear = new Date(max).getFullYear();
        const span = YEAR_SPANS.find((s) => Math.floor(maxYear / s) - Math.floor(minYear / s) + 1 <= MAX_DATE_BUCKETS)
            ?? YEAR_SPANS[YEAR_SPANS.length - 1];
        const bucketStart = (year: number) => Math.floor(year / span) * span;

        const counts = new Map<number, number>();
        for (const [id, time] of times) {
            const start = bucketStart(new Date(time).getFullYear());
            counts.set(start, (counts.get(start) ?? 0) + 1);
            keysByPointId.set(id, [`year:${start}`]);
            colorByPointId.set(id, rampColor(ramp, toT(time)));
        }

        for (const start of [...counts.keys()].sort((a, b) => a - b)) {
            // Trim the outer buckets to the years actually present ("2025–2026", not "2025–2029").
            const first = Math.max(start, minYear);
            const last = Math.min(start + span - 1, maxYear);
            // A bucket takes the gradient's color at its middle, clamped to the dates actually present.
            const middle = (new Date(first, 0, 1).getTime() + new Date(last + 1, 0, 1).getTime()) / 2;
            legend.push({
                key: `year:${start}`,
                label: first === last ? String(first) : `${first}–${last}`,
                color: rampColor(ramp, toT(Math.min(Math.max(middle, min), max))),
                count: counts.get(start)!,
            });
        }
    }

    const undated = points.filter((point) => !times.has(point.id));
    if (undated.length > 0) {
        legend.push({ key: UNDATED_KEY, label: 'Undated', color: NONE_COLOR, count: undated.length });
        for (const point of undated) {
            keysByPointId.set(point.id, [UNDATED_KEY]);
        }
    }

    return { legend, keysByPointId, colorByPointId };
}

export function computeMapColoring(
    points: SemanticMapPoint[],
    mode: MapColorMode,
    { isDark = false }: { isDark?: boolean } = {},
): MapColoring {
    if (mode === 'date') {
        return byDate(points, isDark);
    }
    return mode === 'tag' ? byTag(points) : byCluster(points);
}
