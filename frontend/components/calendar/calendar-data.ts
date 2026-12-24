import type { Video } from '@/lib/types';
import { isDateOnly, parseRecordedAt } from '@/lib/dates';
import { dayKey } from '@/lib/heatmap';

export type Measure = 'count' | 'minutes';

export interface DayStats {
    count: number;
    seconds: number;
    /** Oldest first. */
    videos: Video[];
}

export interface CalendarData {
    byDay: Map<string, DayStats>;
    /** Every year from the newest video's to the oldest's, newest first. */
    years: number[];
    undated: Video[];
    /** The most recent day with a video, if any. */
    latestDay: string | null;
}

export function buildCalendarData(videos: Video[]): CalendarData {
    const byDay = new Map<string, DayStats>();
    const undated: Video[] = [];
    for (const video of videos) {
        const date = parseRecordedAt(video.recorded_at);
        if (!date) {
            undated.push(video);
            continue;
        }
        const key = dayKey(date);
        const stats = byDay.get(key) ?? { count: 0, seconds: 0, videos: [] };
        stats.count += 1;
        stats.seconds += video.duration_sec ?? 0;
        stats.videos.push(video);
        byDay.set(key, stats);
    }
    for (const stats of byDay.values()) {
        stats.videos.sort((a, b) => (a.recorded_at ?? '').localeCompare(b.recorded_at ?? ''));
    }

    const keys = [...byDay.keys()].sort();
    const latestDay = keys.at(-1) ?? null;
    const years: number[] = [];
    if (keys.length > 0) {
        const first = Number(keys[0].slice(0, 4));
        const last = Number(keys[keys.length - 1].slice(0, 4));
        for (let y = last; y >= first; y--) years.push(y);
    }
    return { byDay, years, undated, latestDay };
}

/** Upper bounds of heat levels 1–3; anything above the last is level 4. */
const LEVEL_LIMITS: Record<Measure, number[]> = {
    count: [1, 3, 6],
    minutes: [5, 15, 30],
};

export const LEVEL_LABELS: Record<Measure, string[]> = {
    count: ['None', '1', '2–3', '4–6', '7+'],
    minutes: ['None', '<5', '5–15', '15–30', '30+'],
};

export function dayValue(stats: DayStats | undefined, measure: Measure): number {
    if (!stats) return 0;
    return measure === 'count' ? stats.count : stats.seconds / 60;
}

export function heatLevel(value: number, measure: Measure): number {
    if (value <= 0) return 0;
    const limits = LEVEL_LIMITS[measure];
    // Minutes use "under" limits (<5), counts use "up to" limits (≤3).
    const index = limits.findIndex((limit) => (measure === 'count' ? value <= limit : value < limit));
    return index === -1 ? 4 : index + 1;
}

export function formatDuration(seconds: number): string {
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    const hours = seconds / 3600;
    return `${hours.toFixed(hours < 10 ? 1 : 0)} h`;
}

export function plural(n: number, word: string): string {
    return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

/** The clock time a video was recorded at, or null when only its date is known. */
export function timeOfDay(video: Video): string | null {
    if (!video.recorded_at || isDateOnly(video.recorded_at)) return null;
    const date = parseRecordedAt(video.recorded_at);
    return date ? date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
}
