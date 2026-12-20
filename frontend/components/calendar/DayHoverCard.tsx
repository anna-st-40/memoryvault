'use client';

import { CirclePlayIcon } from 'lucide-react';
import { videoThumbnailUrl } from '@/lib/api';
import { parseRecordedAt } from '@/lib/dates';
import { formatSeconds } from '@/lib/time';
import type { DayStats } from './calendar-data';
import { formatDuration, plural, timeOfDay } from './calendar-data';

/** Videos listed before the rest are summed up as "+N more". */
const MAX_SHOWN = 5;
const WIDTH = 256;
const MARGIN = 8;
/** Below this much room above the cell, the card opens underneath it instead. */
const ROOM_ABOVE = 240;

interface DayHoverCardProps {
    day: string;
    stats: DayStats | undefined;
    /** The hovered cell, in viewport coordinates. */
    anchor: DOMRect;
}

/** A preview of one day's videos, floating over the hovered calendar cell. */
export default function DayHoverCard({ day, stats, anchor }: DayHoverCardProps) {
    const videos = stats?.videos ?? [];
    const shown = videos.slice(0, MAX_SHOWN);
    const title = parseRecordedAt(day)!.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

    const center = anchor.left + anchor.width / 2;
    const left = Math.min(Math.max(center - WIDTH / 2, MARGIN), window.innerWidth - WIDTH - MARGIN);
    const above = anchor.top >= ROOM_ABOVE;
    const position = above
        ? { left, bottom: window.innerHeight - anchor.top + 6 }
        : { left, top: anchor.bottom + 6 };

    return (
        <div
            aria-hidden="true"
            className="pointer-events-none fixed z-50 rounded-lg border bg-popover p-3 text-popover-foreground shadow-md"
            style={{ ...position, width: WIDTH }}
        >
            <p className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-50">{title}</p>
            <p className="text-xs text-muted-foreground">
                {videos.length === 0 ? 'No videos' : plural(videos.length, 'video')}
                {stats && stats.seconds > 0 && ` · ${formatDuration(stats.seconds)}`}
            </p>
            {shown.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1.5">
                    {shown.map((video) => {
                        const time = timeOfDay(video);
                        const details = [time, video.duration_sec ? formatSeconds(video.duration_sec) : null].filter(Boolean).join(' · ');
                        return (
                            <li key={video.id} className="flex items-center gap-2">
                                <div className="relative aspect-video w-12 shrink-0 overflow-hidden rounded-sm bg-zinc-100 dark:bg-zinc-800">
                                    {video.thumbnail_path ? (
                                        <img
                                            src={videoThumbnailUrl(video)}
                                            alt=""
                                            className="absolute inset-0 h-full w-full bg-black object-contain"
                                        />
                                    ) : (
                                        <CirclePlayIcon className="absolute inset-0 m-auto size-3.5 text-zinc-300 dark:text-zinc-600" />
                                    )}
                                </div>
                                <div className="min-w-0">
                                    <p className="truncate text-xs text-zinc-900 dark:text-zinc-100">{video.title ?? video.filename}</p>
                                    {details && <p className="text-[11px] text-muted-foreground">{details}</p>}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
            {videos.length > MAX_SHOWN && (
                <p className="mt-1.5 text-[11px] text-muted-foreground">+{videos.length - MAX_SHOWN} more · click to see all</p>
            )}
        </div>
    );
}
