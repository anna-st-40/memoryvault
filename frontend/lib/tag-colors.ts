import type { CSSProperties } from 'react';

/** Tag color palette. Keys must match TAG_COLORS in shared/memoryvault_shared/models.py. */
export const TAG_COLORS = [
    { key: 'red', label: 'Red', hex: '#ef5350' },
    { key: 'pink', label: 'Pink', hex: '#ec407a' },
    { key: 'purple', label: 'Purple', hex: '#ab47bc' },
    { key: 'deep_purple', label: 'Deep purple', hex: '#7e57c2' },
    { key: 'indigo', label: 'Indigo', hex: '#5c6bc0' },
    { key: 'blue', label: 'Blue', hex: '#42a5f5' },
    { key: 'light_blue', label: 'Light blue', hex: '#29b6f6' },
    { key: 'cyan', label: 'Cyan', hex: '#26c6da' },
    { key: 'teal', label: 'Teal', hex: '#26a69a' },
    { key: 'green', label: 'Green', hex: '#66bb6a' },
    { key: 'light_green', label: 'Light green', hex: '#9ccc65' },
    { key: 'lime', label: 'Lime', hex: '#d4e157' },
    { key: 'yellow', label: 'Yellow', hex: '#ffee58' },
    { key: 'amber', label: 'Amber', hex: '#ffca28' },
    { key: 'orange', label: 'Orange', hex: '#ffa726' },
    { key: 'deep_orange', label: 'Deep orange', hex: '#ff7043' },
    { key: 'brown', label: 'Brown', hex: '#8d6e63' },
    { key: 'grey', label: 'Grey', hex: '#bdbdbd' },
    { key: 'blue_grey', label: 'Blue grey', hex: '#78909c' },
] as const;

export type TagColorKey = (typeof TAG_COLORS)[number]['key'];

const FALLBACK = TAG_COLORS.find((c) => c.key === 'grey')!;

export function tagColor(key: string | null | undefined) {
    return TAG_COLORS.find((c) => c.key === key) ?? FALLBACK;
}

/** Translucent mix of the color, readable on both light and dark backgrounds. */
export function tint(hex: string, percent: number): string {
    return `color-mix(in oklab, ${hex} ${percent}%, transparent)`;
}

/** Tinted background and border for an unselected tag chip. */
export function tagChipStyle(key: string | null | undefined): CSSProperties {
    const { hex } = tagColor(key);
    return { backgroundColor: tint(hex, 14), borderColor: tint(hex, 40) };
}

/** Same rule the backend uses for tags created without a color: the least-used color, palette order on ties. */
export function suggestTagColor(usedColors: string[]): TagColorKey {
    const usage = new Map<string, number>();
    for (const c of usedColors) usage.set(c, (usage.get(c) ?? 0) + 1);
    let best: TagColorKey = TAG_COLORS[0].key;
    for (const { key } of TAG_COLORS) {
        if ((usage.get(key) ?? 0) < (usage.get(best) ?? 0)) best = key;
    }
    return best;
}
