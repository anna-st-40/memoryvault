/**
 * Shared pieces of the recording heatmaps. The colors are the --heat-0 … --heat-4
 * CSS variables in globals.css, so they follow the light and dark themes.
 */

/** Number of steps in the heat scale, from no videos (0) to the most. */
export const HEAT_STEPS = 5;

/** The color of one step of the scale. */
export function heatVar(level: number): string {
    return `var(--heat-${Math.max(0, Math.min(HEAT_STEPS - 1, level))})`;
}

/** A color anywhere along the scale, blending between steps: `t` runs from 0 (none) to 1 (most). */
export function heatColor(t: number): string {
    const x = Math.max(0, Math.min(1, t)) * (HEAT_STEPS - 1);
    const i = Math.min(HEAT_STEPS - 2, Math.floor(x));
    const pct = Math.round((x - i) * 100);
    if (pct === 0) return heatVar(i);
    if (pct === 100) return heatVar(i + 1);
    return `color-mix(in oklab, ${heatVar(i + 1)} ${pct}%, ${heatVar(i)})`;
}

/** Months counted from year 0, so consecutive months differ by one. */
export function monthIndex(date: Date): number {
    return date.getFullYear() * 12 + date.getMonth();
}

/** First day of the month with the given monthIndex. */
export function monthStart(index: number): Date {
    return new Date(Math.floor(index / 12), index % 12, 1);
}

/** Local calendar date as "YYYY-MM-DD". */
export function dayKey(date: Date): string {
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${m}-${d}`;
}
