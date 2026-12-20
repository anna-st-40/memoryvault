'use client';

import { memo } from 'react';
import type { KeyboardEvent } from 'react';
import { dayKey, heatVar } from '@/lib/heatmap';
import { cn } from '@/lib/utils';
import type { DayStats, Measure } from './calendar-data';
import { dayValue, formatDuration, heatLevel, plural } from './calendar-data';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Rows run Monday to Sunday; only every other one is labelled. */
const WEEKDAY_LABELS = ['Mon', '', 'Wed', '', 'Fri', '', ''];
const CELL = 12;
const GAP = 3;

interface YearHeatmapProps {
    year: number;
    byDay: Map<string, DayStats>;
    measure: Measure;
    selectedDay: string | null;
    /** The one day of the whole calendar that is in the tab order. */
    focusDay: string | null;
    today: string;
    onSelect: (day: string) => void;
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>, day: string) => void;
}

/** One year as a grid of days: a column per week, a row per weekday. */
function YearHeatmap({ year, byDay, measure, selectedDay, focusDay, today, onSelect, onKeyDown }: YearHeatmapProps) {
    const lead = (new Date(year, 0, 1).getDay() + 6) % 7;
    const days: { key: string; date: Date }[] = [];
    for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
        days.push({ key: dayKey(d), date: new Date(d) });
    }
    const weeks = Math.ceil((lead + days.length) / 7);

    let count = 0;
    let seconds = 0;
    for (const { key } of days) {
        const stats = byDay.get(key);
        if (stats) {
            count += stats.count;
            seconds += stats.seconds;
        }
    }

    const monthStarts = days
        .map(({ date }, i) => ({ date, column: Math.floor((lead + i) / 7) + 1 }))
        .filter(({ date }) => date.getDate() === 1);

    return (
        <section aria-label={`${year}: ${plural(count, 'video')}`} className="flex items-start gap-5">
            <div className="w-28 shrink-0 pt-4">
                <h2 className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-50">{year}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{plural(count, 'video')}</p>
                {seconds > 0 && <p className="text-xs text-muted-foreground">{formatDuration(seconds)} recorded</p>}
            </div>
            <div>
                <div
                    aria-hidden="true"
                    className="ml-7.5 grid h-4 text-[11px] text-muted-foreground"
                    style={{ gridTemplateColumns: `repeat(${weeks}, ${CELL}px)`, columnGap: GAP }}
                >
                    {monthStarts.map(({ date, column }) => (
                        <span key={date.getMonth()} style={{ gridColumn: `${column} / span 3`, gridRow: 1 }}>
                            {MONTHS[date.getMonth()]}
                        </span>
                    ))}
                </div>
                <div className="flex gap-1.5">
                    <div
                        aria-hidden="true"
                        className="grid w-6 text-[10px] leading-3 text-muted-foreground"
                        style={{ gridTemplateRows: `repeat(7, ${CELL}px)`, rowGap: GAP }}
                    >
                        {WEEKDAY_LABELS.map((label, i) => <span key={i}>{label}</span>)}
                    </div>
                    <div
                        className="grid grid-flow-col"
                        style={{ gridTemplateRows: `repeat(7, ${CELL}px)`, gridAutoColumns: CELL, gap: GAP }}
                    >
                        {lead > 0 && <span style={{ gridRow: `1 / span ${lead}` }} />}
                        {days.map(({ key, date }) => {
                            const stats = byDay.get(key);
                            // Keep future days empty, unless a video somehow carries a future date.
                            if (key > today && !stats) return <span key={key} />;
                            const n = stats?.count ?? 0;
                            const label = `${date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}: ${plural(n, 'video')}${stats && stats.seconds > 0 ? `, ${formatDuration(stats.seconds)}` : ''}`;
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    data-day={key}
                                    tabIndex={key === focusDay ? 0 : -1}
                                    aria-label={label}
                                    aria-pressed={key === selectedDay}
                                    title={label}
                                    onClick={() => onSelect(key)}
                                    onKeyDown={(e) => onKeyDown(e, key)}
                                    className={cn(
                                        'size-3 rounded-[2px] outline-none hover:ring-1 hover:ring-foreground/60 focus-visible:ring-2 focus-visible:ring-ring',
                                        key === selectedDay && 'ring-2 ring-foreground ring-offset-1 ring-offset-background hover:ring-2 hover:ring-foreground',
                                    )}
                                    style={{ background: heatVar(heatLevel(dayValue(stats, measure), measure)) }}
                                />
                            );
                        })}
                    </div>
                </div>
            </div>
        </section>
    );
}

export default memo(YearHeatmap);
