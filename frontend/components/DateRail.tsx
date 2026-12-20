'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, RefObject } from 'react';
import type { Video } from '@/lib/types';
import { parseRecordedAt } from '@/lib/dates';
import { heatColor, monthIndex, monthStart } from '@/lib/heatmap';
import { cn } from '@/lib/utils';

interface DateRailProps {
    /** The videos in the order the grid shows them, newest first. */
    videos: Video[];
    /** The grid whose children are the cards, one per video, in the same order. */
    gridRef: RefObject<HTMLElement | null>;
    /** Height of the sticky toolbar over the scroll area, so jumps land below it. */
    topOffset: number;
    className?: string;
    style?: CSSProperties;
}

interface RailModel {
    /** Month of each video in `videos`, or null when it has no date. */
    months: (number | null)[];
    newest: number;
    oldest: number;
    /** Months from newest to oldest, inclusive. */
    span: number;
    countByMonth: Map<number, number>;
    /** Months that have videos, newest first. */
    filledMonths: number[];
    gradient: string;
    firstUndated: number;
    undatedCount: number;
}

const SCROLL_MARGIN = 16;

function formatMonth(month: number): string {
    return monthStart(month).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function smooth(values: number[], sigma: number): number[] {
    const r = Math.ceil(sigma * 3);
    const weights = Array.from({ length: 2 * r + 1 }, (_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)));
    return values.map((_, i) => {
        let sum = 0;
        let total = 0;
        for (let k = -r; k <= r; k++) {
            const j = i + k;
            if (j < 0 || j >= values.length) continue;
            sum += values[j] * weights[k + r];
            total += weights[k + r];
        }
        return sum / total;
    });
}

function buildModel(videos: Video[]): RailModel | null {
    const dates = videos.map((v) => parseRecordedAt(v.recorded_at));
    const months = dates.map((d) => (d ? monthIndex(d) : null));
    const dated = months.filter((m): m is number => m !== null);
    if (dated.length === 0) return null;

    const newest = dated.reduce((a, b) => Math.max(a, b));
    const oldest = dated.reduce((a, b) => Math.min(a, b));
    const span = newest - oldest + 1;
    if (span < 2) return null;

    const countByMonth = new Map<number, number>();
    for (const m of dated) countByMonth.set(m, (countByMonth.get(m) ?? 0) + 1);

    // Split each month into a few bins so the gradient shows more than one color per month,
    // but keep the number of gradient stops modest for long libraries.
    const perMonth = span <= 60 ? 4 : span <= 150 ? 2 : 1;
    const perDay = new Array<number>(span * perMonth).fill(0);
    for (const date of dates) {
        if (!date) continue;
        const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
        const inMonth = Math.min(perMonth - 1, Math.floor(((date.getDate() - 1) * perMonth) / days));
        // Newest at the top: row 0 is the end of the newest month.
        const row = (newest - monthIndex(date)) * perMonth + (perMonth - 1 - inMonth);
        perDay[row] += perMonth / days;
    }
    const density = smooth(perDay, 1.5);
    const max = density.reduce((a, b) => Math.max(a, b), 0) || 1;
    const stops = density.map((v, i) => `${heatColor(Math.sqrt(v / max))} ${(((i + 0.5) / density.length) * 100).toFixed(2)}%`);

    const firstUndated = months.indexOf(null);
    return {
        months,
        newest,
        oldest,
        span,
        countByMonth,
        filledMonths: [...countByMonth.keys()].sort((a, b) => b - a),
        gradient: `linear-gradient(to bottom, ${stops.join(', ')})`,
        firstUndated,
        undatedCount: videos.length - dated.length,
    };
}

/**
 * A vertical bar beside the grid, shaded by how many videos were recorded when.
 * Clicking or dragging it scrolls the grid to that month; the marker follows the scroll.
 */
export default function DateRail({ videos, gridRef, topOffset, className, style }: DateRailProps) {
    const model = useMemo(() => buildModel(videos), [videos]);
    const barRef = useRef<HTMLDivElement>(null);
    const dragging = useRef(false);
    const keyTarget = useRef<{ month: number; at: number } | null>(null);
    const [current, setCurrent] = useState<number | null>(null);
    const [dragMonth, setDragMonth] = useState<number | null>(null);
    const [hoverMonth, setHoverMonth] = useState<number | null>(null);
    const [barHeight, setBarHeight] = useState(0);

    useEffect(() => {
        const bar = barRef.current;
        if (!bar) return;
        const observer = new ResizeObserver(([entry]) => setBarHeight(entry.contentRect.height));
        observer.observe(bar);
        return () => observer.disconnect();
    }, [model]);

    // Track the month of the first card showing below the toolbar.
    useEffect(() => {
        const container = document.getElementById('main-scroll');
        if (!container || !model) return;
        let frame = 0;
        const update = () => {
            frame = 0;
            const cards = gridRef.current?.children;
            if (!cards || cards.length === 0) return;
            // A card counts once more than the jump margin of it shows below the toolbar,
            // so a jump to a card marks that card and not the row above it.
            const top = container.getBoundingClientRect().top + topOffset + SCROLL_MARGIN;
            let lo = 0;
            let hi = cards.length - 1;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (cards[mid].getBoundingClientRect().bottom > top) hi = mid;
                else lo = mid + 1;
            }
            let month: number | null = null;
            for (let i = lo; i < model.months.length && month === null; i++) month = model.months[i];
            for (let i = lo - 1; i >= 0 && month === null; i--) month = model.months[i];
            setCurrent(month);
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        schedule();
        container.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule);
        return () => {
            cancelAnimationFrame(frame);
            container.removeEventListener('scroll', schedule);
            window.removeEventListener('resize', schedule);
        };
    }, [model, gridRef, topOffset]);

    const scrollToIndex = useCallback((index: number, smoothScroll: boolean) => {
        const container = document.getElementById('main-scroll');
        const card = gridRef.current?.children[index];
        if (!container || !card) return;
        const top = card.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
        // The newest video goes back to the very top, with the video count above the grid.
        const target = index === 0 ? 0 : Math.max(0, top - topOffset - SCROLL_MARGIN);
        container.scrollTo({ top: target, behavior: smoothScroll ? 'smooth' : 'auto' });
    }, [gridRef, topOffset]);

    /** Scroll to the newest video recorded in or before `month`. */
    const jumpTo = useCallback((month: number, smoothScroll: boolean) => {
        if (!model) return;
        let index = model.months.findIndex((m) => m !== null && m <= month);
        if (index === -1) index = model.months.findLastIndex((m) => m !== null);
        if (index !== -1) scrollToIndex(index, smoothScroll);
    }, [model, scrollToIndex]);

    if (!model) return null;

    const monthAt = (clientY: number) => {
        const rect = barRef.current!.getBoundingClientRect();
        const f = Math.min(0.9999, Math.max(0, (clientY - rect.top) / rect.height));
        return model.newest - Math.floor(f * model.span);
    };
    const position = (month: number) => `${((model.newest - month + 0.5) / model.span) * 100}%`;
    const countLabel = (month: number) => {
        const n = model.countByMonth.get(month) ?? 0;
        return `${formatMonth(month)} · ${n} ${n === 1 ? 'video' : 'videos'}`;
    };

    function onPointerDown(e: PointerEvent<HTMLDivElement>) {
        if (e.button !== 0) return;
        // Let the browser focus the bar itself: a click then gets no focus ring, which is
        // kept for keyboard focus. (Cancelling this event and calling focus() shows the ring.)
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        const month = monthAt(e.clientY);
        setDragMonth(month);
        jumpTo(month, false);
    }

    function onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const month = monthAt(e.clientY);
        setHoverMonth(month);
        if (dragging.current && month !== dragMonth) {
            setDragMonth(month);
            jumpTo(month, false);
        }
    }

    function endDrag() {
        dragging.current = false;
        setDragMonth(null);
    }

    function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
        if (!model) return;
        // Repeated presses step on from the last target even before the scroll catches up.
        const recent = keyTarget.current && Date.now() - keyTarget.current.at < 800 ? keyTarget.current.month : null;
        const base = recent ?? current ?? model.newest;
        const filled = model.filledMonths;
        let target: number | undefined;
        switch (e.key) {
            case 'ArrowUp': target = [...filled].reverse().find((m) => m > base); break;
            case 'ArrowDown': target = filled.find((m) => m < base); break;
            case 'PageUp': target = [...filled].reverse().find((m) => m >= base + 12) ?? filled[0]; break;
            case 'PageDown': target = filled.find((m) => m <= base - 12) ?? filled[filled.length - 1]; break;
            case 'Home': target = filled[0]; break;
            case 'End': target = filled[filled.length - 1]; break;
            default: return;
        }
        e.preventDefault();
        if (target === undefined) return;
        keyTarget.current = { month: target, at: Date.now() };
        jumpTo(target, false);
    }

    const shown = dragMonth ?? current;
    const firstYear = Math.floor(model.oldest / 12);
    const lastYear = Math.floor(model.newest / 12);
    const years: { year: number; top: string }[] = [];
    const boundaries: string[] = [];
    for (let y = lastYear; y >= firstYear; y--) {
        const top = Math.min(model.newest, y * 12 + 11);
        const bottom = Math.max(model.oldest, y * 12);
        const rows = top - bottom + 1;
        // Only label a year when its stretch of the bar has room for the text.
        if ((rows / model.span) * barHeight >= 14) {
            years.push({ year: y, top: `${((model.newest - top + rows / 2) / model.span) * 100}%` });
        }
        if (y * 12 > model.oldest) boundaries.push(`${((model.newest - y * 12 + 1) / model.span) * 100}%`);
    }

    return (
        <div className={cn('flex w-16 shrink-0 select-none flex-col gap-2', className)} style={style}>
            <div className="flex min-h-0 flex-1 gap-1.5">
                <div className="relative flex-1" aria-hidden="true">
                    {years.map(({ year, top }) => (
                        <span
                            key={year}
                            className="absolute right-0 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground"
                            style={{ top }}
                        >
                            {year}
                        </span>
                    ))}
                </div>
                <div
                    ref={barRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Jump to month"
                    aria-orientation="vertical"
                    aria-valuemin={model.oldest}
                    aria-valuemax={model.newest}
                    aria-valuenow={shown ?? model.newest}
                    aria-valuetext={shown !== null ? countLabel(shown) : undefined}
                    className="relative w-3 cursor-pointer touch-none rounded-full shadow-[inset_0_0_0_1px_var(--border)] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    style={{ background: model.gradient }}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onPointerLeave={() => setHoverMonth(null)}
                    onKeyDown={onKeyDown}
                >
                    {boundaries.map((top) => (
                        <span key={top} className="pointer-events-none absolute -left-1.5 h-px w-1 bg-border" style={{ top }} />
                    ))}
                    {shown !== null && (
                        <>
                            <span
                                className="pointer-events-none absolute -inset-x-1 h-0.5 -translate-y-1/2 rounded-full bg-foreground"
                                style={{ top: position(shown) }}
                            />
                            {hoverMonth === null && (
                                <span
                                    className="pointer-events-none absolute right-full z-10 mr-2.5 -translate-y-1/2 whitespace-nowrap rounded bg-foreground px-1.5 py-0.5 text-[11px] text-background"
                                    style={{ top: position(shown) }}
                                >
                                    {formatMonth(shown)}
                                </span>
                            )}
                        </>
                    )}
                    {hoverMonth !== null && (
                        <span
                            className="pointer-events-none absolute right-full z-10 mr-2.5 -translate-y-1/2 whitespace-nowrap rounded bg-foreground px-1.5 py-0.5 text-[11px] text-background shadow-sm"
                            style={{ top: position(hoverMonth) }}
                        >
                            {countLabel(hoverMonth)}
                        </span>
                    )}
                </div>
            </div>
            {model.undatedCount > 0 && (
                <button
                    type="button"
                    onClick={() => scrollToIndex(model.firstUndated, true)}
                    className="self-end rounded px-1 text-[10px] leading-4 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                    No date · {model.undatedCount}
                </button>
            )}
        </div>
    );
}
