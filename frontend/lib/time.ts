/** Format whole seconds as `m:ss`, or `h:mm:ss` once an hour is reached. */
export function formatSeconds(totalSeconds: number): string {
    const s = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = (s % 60).toString().padStart(2, '0');
    return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatMs(ms: number): string {
    return formatSeconds(ms / 1000);
}
