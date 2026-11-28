const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True when the value carries only a calendar date, with no time of day. */
export function isDateOnly(value: string): boolean {
    return DATE_ONLY.test(value);
}

/**
 * Parse a recorded_at value. Date-only strings ("2020-12-31") are read as a
 * local calendar date; `new Date("2020-12-31")` would read them as UTC midnight,
 * which shows as the previous day in time zones behind UTC.
 */
export function parseRecordedAt(value: string | null | undefined): Date | null {
    if (!value) return null;
    const m = DATE_ONLY.exec(value);
    const date = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** Format a recorded_at value; the time is shown only if requested and actually known. */
export function formatRecordedAt(
    value: string | null | undefined,
    { withTime = false, month = 'long' }: { withTime?: boolean; month?: 'long' | 'short' } = {},
): string {
    if (!value) return 'Unknown date';
    const date = parseRecordedAt(value);
    if (!date) return value;
    const d = date.toLocaleDateString('en-US', { year: 'numeric', month, day: 'numeric' });
    if (!withTime || isDateOnly(value)) return d;
    return `${d}, ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}
