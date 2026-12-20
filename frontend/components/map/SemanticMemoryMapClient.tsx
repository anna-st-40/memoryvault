'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { useTheme } from 'next-themes';
import { RotateCcw } from 'lucide-react';
import type { ECharts, EChartsOption } from 'echarts';
import type { SemanticMapPoint } from '@/lib/types';
import SemanticMapDetailsPanel from './SemanticMapDetailsPanel';
import { parseRecordedAt } from '@/lib/dates';
import { computeMapColoring, type MapColorMode } from '@/lib/map-colors';
import { cn } from '@/lib/utils';

const ReactECharts = dynamic(async () => {
    // echarts-gl registers the 3D chart types (grid3D, scatter3D) on the shared echarts instance.
    await import('echarts-gl');
    return import('echarts-for-react');
}, {
    ssr: false,
    loading: () => (
        <div className="flex h-full min-h-125 items-center justify-center rounded-xl border border-zinc-200 bg-white text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            Loading map...
        </div>
    ),
});

interface SemanticMemoryMapClientProps {
    points: SemanticMapPoint[];
}

interface EChartEventPoint {
    componentType?: string;
    dataIndex?: number;
    data?: unknown;
}

// echarts-gl's default camera, which "Reset view" returns to. It's deliberately left out of the
// chart option: every option update would otherwise snap the camera back to it.
const DEFAULT_VIEW = {
    alpha: 20,
    beta: 40,
    distance: 200,
    center: [0, 0, 0],
};

const COLOR_MODE_LABELS: Record<MapColorMode, string> = {
    cluster: 'Cluster',
    tag: 'Tag',
    date: 'Date',
};

/**
 * Ref callback for a sideways-scrolling row: a plain mouse wheel scrolls it horizontally.
 * The listener is attached by hand because React's onWheel is passive and can't stop the page scrolling too.
 */
function scrollSidewaysOnWheel(element: HTMLElement | null) {
    if (!element) {
        return;
    }
    const onWheel = (event: WheelEvent) => {
        const isVertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
        if (!isVertical || element.scrollWidth <= element.clientWidth) {
            return;
        }
        event.preventDefault();
        element.scrollLeft += event.deltaY;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
}

function getPointIdFromEvent(event: unknown, sourcePoints: SemanticMapPoint[]): string | null {
    const maybeEvent = event as EChartEventPoint;

    if (maybeEvent?.componentType !== 'series') {
        return null;
    }

    if (
        maybeEvent?.data != null
        && typeof maybeEvent.data === 'object'
        && 'id' in maybeEvent.data
    ) {
        const maybeId = (maybeEvent.data as { id?: unknown }).id;
        if (typeof maybeId === 'string' || typeof maybeId === 'number') {
            return String(maybeId);
        }
    }

    if (typeof maybeEvent?.dataIndex === 'number') {
        const mapped = sourcePoints[maybeEvent.dataIndex];
        if (mapped?.id) {
            return mapped.id;
        }
    }

    return null;
}

function formatDate(value?: string | null): string {
    if (!value) {
        return 'Unknown date';
    }

    const parsed = parseRecordedAt(value);
    if (!parsed) {
        return value;
    }

    return parsed.toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
    });
}

export default function SemanticMemoryMapClient({ points }: SemanticMemoryMapClientProps) {
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [hoverCardPosition, setHoverCardPosition] = useState<{ x: number; y: number } | null>(null);
    const mousePositionRef = useRef<{ x: number; y: number } | null>(null);
    // Set by the chart's mousemove when the cursor is over a point, and read (then cleared) by the
    // container's mousemove that follows for the same native event.
    const overPointRef = useRef(false);
    const chartRef = useRef<ECharts | null>(null);
    const { resolvedTheme } = useTheme();
    const isDark = resolvedTheme === 'dark';

    const filteredPoints = points;

    const [colorMode, setColorMode] = useState<MapColorMode>('cluster');
    // A legend entry the user clicked: its points stay lit and the rest fade.
    const [highlightedKey, setHighlightedKey] = useState<string | null>(null);

    const coloring = useMemo(() => computeMapColoring(points, colorMode, { isDark }), [points, colorMode, isDark]);
    const colorByKey = useMemo(
        () => new Map(coloring.legend.map((entry) => [entry.key, entry.color])),
        [coloring],
    );
    // Drop a highlight whose entry no longer exists (e.g. after switching modes).
    const activeHighlight = highlightedKey && colorByKey.has(highlightedKey) ? highlightedKey : null;

    const changeColorMode = (mode: MapColorMode) => {
        setColorMode(mode);
        setHighlightedKey(null);
    };

    const selectedPoint = useMemo(() => {
        if (!selectedId) {
            return null;
        }

        return points.find((point) => point.id === selectedId) || null;
    }, [points, selectedId]);

    const hoveredPoint = useMemo(() => {
        if (!hoveredId) {
            return null;
        }

        return points.find((point) => point.id === hoveredId) || null;
    }, [points, hoveredId]);

    const chartOption = useMemo<EChartsOption>(() => {
        const lineColor = isDark ? '#3f3f46' : '#d4d4d8';
        const splitColor = isDark ? 'rgba(63, 63, 70, 0.45)' : 'rgba(212, 212, 216, 0.6)';
        const axis = {
            type: 'value',
            name: '',
            min: 'dataMin',
            max: 'dataMax',
            axisLine: { lineStyle: { color: lineColor } },
            axisTick: { show: false },
            axisLabel: { show: false },
            splitLine: { lineStyle: { color: splitColor } },
            axisPointer: { show: false },
        };

        // echarts-gl options (grid3D, scatter3D) aren't part of EChartsOption's types.
        return {
            tooltip: {
                show: false,
            },
            xAxis3D: axis,
            yAxis3D: axis,
            zAxis3D: axis,
            grid3D: {
                boxWidth: 100,
                boxHeight: 100,
                boxDepth: 100,
                environment: 'none',
                axisPointer: { show: false },
                viewControl: {
                    minDistance: 60,
                    maxDistance: 500,
                    rotateSensitivity: 1.2,
                    zoomSensitivity: 1.2,
                    panSensitivity: 1,
                    // Left-drag rotates, right-drag pans, wheel zooms.
                    rotateMouseButton: 'left',
                    panMouseButton: 'right',
                    animationDurationUpdate: 400,
                },
            },
            series: [
                {
                    type: 'scatter3D',
                    data: filteredPoints.map((point) => {
                        const isSelected = point.id === selectedId;
                        const keys = coloring.keysByPointId.get(point.id) ?? [];
                        const isHighlighted = activeHighlight != null && keys.includes(activeHighlight);
                        const isDimmed = activeHighlight != null && !isHighlighted && !isSelected;
                        // A highlighted tag recolors every video carrying it, not only those it already colors.
                        const colorKey = isHighlighted ? activeHighlight : keys[0];

                        return {
                            id: point.id,
                            value: [point.x, point.y, point.z],
                            symbolSize: isSelected ? 18 : 10,
                            itemStyle: {
                                color: coloring.colorByPointId?.get(point.id)
                                    || (colorKey && colorByKey.get(colorKey))
                                    || '#9ca3af',
                                opacity: isSelected ? 1 : isDimmed ? 0.12 : 0.84,
                                borderColor: isDark ? '#18181b' : '#f4f4f5',
                                borderWidth: isSelected ? 2.4 : 0.7,
                            },
                        };
                    }),
                    emphasis: {
                        label: { show: false },
                        itemStyle: { opacity: 1 },
                    },
                },
            ],
        } as unknown as EChartsOption;
    }, [filteredPoints, selectedId, isDark, coloring, colorByKey, activeHighlight]);

    const resetView = useCallback(() => {
        chartRef.current?.setOption({
            grid3D: { viewControl: { ...DEFAULT_VIEW } },
        } as unknown as EChartsOption);
    }, []);

    const chartEvents = useMemo(() => {
        const hoverPoint = (event: unknown) => {
            const pointId = getPointIdFromEvent(event, filteredPoints);
            if (!pointId) {
                return;
            }

            overPointRef.current = true;
            setHoveredId(pointId);
            setHoverCardPosition(mousePositionRef.current);
        };

        // echarts-gl only fires mouseout when moving between two points, not from a point to empty
        // space, so leaving a point is detected in the container's onMouseMove instead.
        return {
            mouseover: hoverPoint,
            mousemove: hoverPoint,
            mouseout: () => {
                setHoveredId(null);
                setHoverCardPosition(null);
            },
            click: (event: unknown) => {
                const pointId = getPointIdFromEvent(event, filteredPoints);
                if (!pointId) {
                    return;
                }

                setSelectedId(pointId);
            },
        };
    }, [filteredPoints]);

    const hasPoints = points.length > 0;
    const hasFilteredResults = filteredPoints.length > 0;

    return (
        <section className="space-y-4">

            {!hasPoints && (
                <div className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                    No semantic map points are available yet.
                </div>
            )}

            {hasPoints && !hasFilteredResults && (
                <div className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                    No points match your current filter.
                </div>
            )}

            {hasPoints && hasFilteredResults && (
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div
                        className="relative min-h-135 rounded-xl border border-zinc-200 bg-white p-2 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
                        onMouseMove={(event) => {
                            mousePositionRef.current = { x: event.clientX, y: event.clientY };
                            if (overPointRef.current) {
                                setHoverCardPosition(mousePositionRef.current);
                            } else if (hoveredId) {
                                setHoveredId(null);
                                setHoverCardPosition(null);
                            }
                            overPointRef.current = false;
                        }}
                        onMouseLeave={() => {
                            setHoveredId(null);
                            setHoverCardPosition(null);
                        }}
                        // Right-drag pans the 3D view, so keep the browser menu out of the way.
                        onContextMenu={(event) => event.preventDefault()}
                    >
                        {/* Overlay controls: the wrapper lets drags through to the chart; the controls themselves take clicks. */}
                        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start gap-x-3 gap-y-2">
                            <div
                                role="radiogroup"
                                aria-label="Color points by"
                                className="pointer-events-auto inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-zinc-200 bg-white/90 p-0.5 text-xs font-medium shadow-sm backdrop-blur-sm dark:border-zinc-700 dark:bg-zinc-900/90"
                            >
                                {(Object.keys(COLOR_MODE_LABELS) as MapColorMode[]).map((mode) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        role="radio"
                                        aria-checked={colorMode === mode}
                                        onClick={() => changeColorMode(mode)}
                                        className={cn(
                                            'rounded-md px-2.5 py-1 transition-colors',
                                            colorMode === mode
                                                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                                                : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
                                        )}
                                    >
                                        {COLOR_MODE_LABELS[mode]}
                                    </button>
                                ))}
                            </div>

                            {/* One row that scrolls sideways rather than wrapping. The right edge fades so a cut-off
                                chip reads as "more this way"; the end padding lets the last chip scroll clear of it. */}
                            <ul
                                ref={scrollSidewaysOnWheel}
                                aria-label="Legend"
                                className="pointer-events-auto flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-8 [scrollbar-width:none] mask-r-from-[calc(100%-2rem)] [&::-webkit-scrollbar]:hidden"
                            >
                                {coloring.legend.map((entry) => {
                                    const isActive = activeHighlight === entry.key;
                                    return (
                                        <li key={entry.key} className="shrink-0">
                                            <button
                                                type="button"
                                                aria-pressed={isActive}
                                                title={isActive ? 'Show all points' : `Highlight ${entry.label}`}
                                                onClick={() => setHighlightedKey(isActive ? null : entry.key)}
                                                className={cn(
                                                    'pointer-events-auto inline-flex max-w-56 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs backdrop-blur-sm transition-colors',
                                                    isActive
                                                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                                        : 'border-zinc-200 bg-white/90 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800',
                                                    activeHighlight && !isActive && 'opacity-60',
                                                )}
                                            >
                                                <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />
                                                <span className="truncate">{entry.label}</span>
                                                <span className={isActive ? 'opacity-70' : 'text-zinc-400 dark:text-zinc-500'}>{entry.count}</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>

                        {/* Merge (not replace) option updates so selecting a point keeps the current camera. */}
                        <ReactECharts
                            option={chartOption}
                            onEvents={chartEvents}
                            onChartReady={(chart: ECharts) => {
                                chartRef.current = chart;
                            }}
                            style={{ width: '100%', height: '100%', minHeight: 520 }}
                            lazyUpdate
                            opts={{ renderer: 'canvas' }}
                        />

                        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-2">
                            <p className="rounded-md bg-white/80 px-2 py-1 text-xs text-zinc-500 backdrop-blur-sm dark:bg-zinc-900/80 dark:text-zinc-400">
                                Drag to rotate · Right-drag to pan · Scroll to zoom
                            </p>
                            <button
                                type="button"
                                onClick={resetView}
                                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white/90 px-2 py-1 text-xs font-medium text-zinc-700 shadow-sm backdrop-blur-sm hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            >
                                <RotateCcw className="size-3.5" />
                                Reset view
                            </button>
                        </div>

                        {hoveredPoint && hoverCardPosition && (
                            <div
                                className="pointer-events-none fixed z-50 w-56 overflow-hidden rounded-lg border border-zinc-200 bg-white/95 shadow-lg backdrop-blur-sm dark:border-zinc-700 dark:bg-zinc-900/95"
                                style={{
                                    left: hoverCardPosition.x + 16,
                                    top: hoverCardPosition.y + 16,
                                }}
                            >
                                {hoveredPoint.thumbnailUrl && (
                                    <Image
                                        src={hoveredPoint.thumbnailUrl}
                                        alt={hoveredPoint.title}
                                        width={224}
                                        height={128}
                                        loading="eager"
                                        unoptimized
                                        className="aspect-video h-auto w-full bg-black object-contain"
                                    />
                                )}
                                <div className="px-3 py-2">
                                    <p className="line-clamp-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                        {hoveredPoint.title}
                                    </p>
                                    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                                        {formatDate(hoveredPoint.date)}
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>

                    <SemanticMapDetailsPanel
                        selectedPoint={selectedPoint}
                    />
                </div>
            )}
        </section>
    );
}
