'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { FunnelIcon } from 'lucide-react';
import { getVideos } from '@/lib/api';
import type { Tag, Video } from '@/lib/types';
import { dayKey, heatVar, HEAT_STEPS } from '@/lib/heatmap';
import { parseRecordedAt } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import YearHeatmap from './YearHeatmap';
import DayPanel from './DayPanel';
import DayHoverCard from './DayHoverCard';
import type { Measure } from './calendar-data';
import { buildCalendarData, LEVEL_LABELS, plural } from './calendar-data';

type LoadState = 'loading' | 'ready' | 'backend-down' | 'error';

/** Days to move for each arrow key: columns are weeks, rows are weekdays. */
const KEY_STEPS: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };

function addDays(key: string, days: number): string {
    const date = parseRecordedAt(key)!;
    date.setDate(date.getDate() + days);
    return dayKey(date);
}

export default function CalendarView() {
    const [videos, setVideos] = useState<Video[]>([]);
    const [loadState, setLoadState] = useState<LoadState>('loading');
    const [measure, setMeasure] = useState<Measure>('minutes');
    const [pickedDay, setPickedDay] = useState<string | null>(null);
    const [showUndated, setShowUndated] = useState(false);
    const [tagIds, setTagIds] = useState<Set<number>>(new Set());
    const [hovered, setHovered] = useState<{ day: string; anchor: DOMRect } | null>(null);
    const focusAfterMove = useRef<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        getVideos()
            .then((data) => {
                if (cancelled) return;
                setVideos(data);
                setLoadState('ready');
            })
            .catch((err) => {
                if (cancelled) return;
                console.error('Failed to fetch videos:', err);
                setLoadState(err instanceof TypeError ? 'backend-down' : 'error');
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const tags = useMemo(() => {
        const byId = new Map<number, Tag>();
        for (const video of videos) for (const tag of video.tags) byId.set(tag.id, tag);
        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }, [videos]);

    // Like the grid's tag filter: a video must carry every selected tag.
    const activeTagIds = useMemo(() => [...tagIds].filter((id) => tags.some((t) => t.id === id)), [tagIds, tags]);
    const filtered = useMemo(
        () => (activeTagIds.length === 0 ? videos : videos.filter((v) => activeTagIds.every((id) => v.tags.some((t) => t.id === id)))),
        [videos, activeTagIds],
    );
    const data = useMemo(() => buildCalendarData(filtered), [filtered]);
    const today = dayKey(new Date());

    // A tag filter can drop the picked day's whole year from view; fall back to the latest day then.
    const pickedShown = pickedDay !== null && data.years.includes(Number(pickedDay.slice(0, 4)));
    const selectedDay = pickedShown ? pickedDay : data.latestDay;
    const focusDay = selectedDay && (selectedDay <= today || data.byDay.has(selectedDay)) ? selectedDay : data.latestDay;

    const selectDay = useCallback((day: string) => {
        setPickedDay(day);
        setShowUndated(false);
    }, []);

    const onDayKeyDown = useCallback((e: KeyboardEvent<HTMLButtonElement>, day: string) => {
        const step = KEY_STEPS[e.key];
        if (step === undefined) return;
        e.preventDefault();
        const next = addDays(day, step);
        // Only move to days that are drawn: not past today, and within the years shown.
        if (!document.querySelector(`[data-day="${next}"]`)) return;
        focusAfterMove.current = next;
        selectDay(next);
    }, [selectDay]);

    useEffect(() => {
        const day = focusAfterMove.current;
        if (!day) return;
        focusAfterMove.current = null;
        document.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus();
    }, [pickedDay]);

    // One shared hover card for every cell, found by delegation rather than a tooltip per day.
    function onGridPointerOver(e: PointerEvent<HTMLElement>) {
        if (e.pointerType !== 'mouse') return;
        const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-day]');
        const day = cell?.dataset.day;
        if (!cell || !day) {
            setHovered(null);
            return;
        }
        if (hovered?.day !== day) setHovered({ day, anchor: cell.getBoundingClientRect() });
    }

    // The card is placed from the cell's position, so drop it once anything scrolls.
    useEffect(() => {
        if (!hovered) return;
        const hide = () => setHovered(null);
        window.addEventListener('scroll', hide, { capture: true, passive: true });
        return () => window.removeEventListener('scroll', hide, { capture: true });
    }, [hovered]);

    function toggleTag(id: number) {
        setTagIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    const selectedStats = selectedDay ? data.byDay.get(selectedDay) : undefined;
    const selectedTitle = selectedDay
        ? parseRecordedAt(selectedDay)!.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : '';
    const tagButtonLabel = activeTagIds.length === 0 ? 'All tags' : plural(activeTagIds.length, 'tag');
    const segment = 'h-7 rounded-md px-3 text-[13px] transition-colors';

    return (
        <div className="flex flex-col">
            <div className="sticky top-0 z-10 bg-background">
                <div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-2 sm:px-6 lg:px-8">
                    <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">Calendar</h1>
                    <div role="group" aria-label="Measure" className="flex gap-0.5 rounded-lg bg-muted p-0.75">
                        {(['minutes', 'count'] as const).map((m) => (
                            <button
                                key={m}
                                type="button"
                                aria-pressed={measure === m}
                                onClick={() => setMeasure(m)}
                                className={cn(
                                    segment,
                                    measure === m
                                        ? 'bg-background text-foreground shadow-sm'
                                        : 'text-muted-foreground hover:text-foreground',
                                )}
                            >
                                {m === 'count' ? 'Videos' : 'Minutes'}
                            </button>
                        ))}
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        {data.undated.length > 0 && (
                            <Button variant="outline" aria-pressed={showUndated} onClick={() => setShowUndated((v) => !v)} className="aria-pressed:bg-muted">
                                No date
                                <span className="font-mono text-xs text-muted-foreground">{data.undated.length}</span>
                            </Button>
                        )}
                        {tags.length > 0 && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="outline"
                                        className={cn(activeTagIds.length > 0 && 'text-blue-600 dark:text-blue-400')}
                                    >
                                        <FunnelIcon data-icon="inline-start" fill={activeTagIds.length > 0 ? 'currentColor' : 'none'} />
                                        {tagButtonLabel}
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="max-h-80 w-52 overflow-y-auto">
                                    <DropdownMenuLabel>Only videos tagged</DropdownMenuLabel>
                                    {tags.map((tag) => (
                                        <DropdownMenuCheckboxItem
                                            key={tag.id}
                                            checked={tagIds.has(tag.id)}
                                            onCheckedChange={() => toggleTag(tag.id)}
                                            onSelect={(e) => e.preventDefault()}
                                        >
                                            {tag.name}
                                        </DropdownMenuCheckboxItem>
                                    ))}
                                    {activeTagIds.length > 0 && (
                                        <>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem onSelect={() => setTagIds(new Set())}>Clear</DropdownMenuItem>
                                        </>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </div>
                </div>
            </div>

            <main className="px-4 py-5 sm:px-6 lg:px-8">
                {loadState === 'loading' && (
                    <p className="flex min-h-64 items-center justify-center text-sm text-zinc-400">Loading...</p>
                )}
                {(loadState === 'backend-down' || loadState === 'error') && (
                    <div className="flex min-h-64 flex-col items-center justify-center gap-4 text-center">
                        <p className="text-sm text-zinc-500 dark:text-zinc-400">
                            {loadState === 'backend-down'
                                ? 'Failed to load videos. Please make sure the backend is running.'
                                : 'Failed to load videos.'}
                        </p>
                        <Button variant="outline" size="lg" onClick={() => window.location.reload()}>Retry</Button>
                    </div>
                )}
                {loadState === 'ready' && filtered.length === 0 && (
                    <p className="flex min-h-64 items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
                        {videos.length === 0 ? 'No videos in the database yet.' : 'No videos have all of the selected tags.'}
                    </p>
                )}
                {loadState === 'ready' && filtered.length > 0 && (
                    <div className="flex flex-wrap items-start gap-8">
                        <section
                            aria-label="Videos per day"
                            onPointerOver={onGridPointerOver}
                            onPointerLeave={() => setHovered(null)}
                            className="flex min-w-0 flex-[999_1_56rem] flex-col gap-6 overflow-x-auto pb-2">
                            <div className="flex items-center gap-4 text-xs text-muted-foreground">
                                <span>{measure === 'count' ? 'Videos per day' : 'Minutes per day'}</span>
                                <div className="flex gap-2.5">
                                    {Array.from({ length: HEAT_STEPS }, (_, level) => (
                                        <span key={level} className="flex items-center gap-1">
                                            <span className="size-3 rounded-xs" style={{ background: heatVar(level) }} />
                                            {LEVEL_LABELS[measure][level]}
                                        </span>
                                    ))}
                                </div>
                            </div>
                            {data.years.length === 0 ? (
                                <p className="text-sm text-muted-foreground">None of these videos has a recording date yet.</p>
                            ) : (
                                data.years.map((year) => (
                                    <YearHeatmap
                                        key={year}
                                        year={year}
                                        byDay={data.byDay}
                                        measure={measure}
                                        selectedDay={showUndated ? null : selectedDay}
                                        focusDay={focusDay}
                                        today={today}
                                        onSelect={selectDay}
                                        onKeyDown={onDayKeyDown}
                                    />
                                ))
                            )}
                        </section>

                        <aside className="flex-[1_1_18rem] max-w-sm lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:overflow-y-auto">
                            {showUndated ? (
                                <DayPanel
                                    eyebrow="Without a recording date"
                                    title="No date"
                                    videos={data.undated}
                                    emptyText="Every video has a date."
                                />
                            ) : selectedDay ? (
                                <DayPanel
                                    eyebrow="Selected day"
                                    title={selectedTitle}
                                    videos={selectedStats?.videos ?? []}
                                    emptyText="Nothing recorded on this day. Pick a colored square."
                                />
                            ) : null}
                        </aside>
                    </div>
                )}
                {loadState === 'ready' && hovered && (
                    <DayHoverCard day={hovered.day} stats={data.byDay.get(hovered.day)} anchor={hovered.anchor} />
                )}
            </main>
        </div>
    );
}
