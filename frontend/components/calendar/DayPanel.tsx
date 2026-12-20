'use client';

import Link from 'next/link';
import { CirclePlayIcon } from 'lucide-react';
import type { Video } from '@/lib/types';
import { videoThumbnailUrl } from '@/lib/api';
import { isDateOnly, parseRecordedAt } from '@/lib/dates';
import { formatSeconds } from '@/lib/time';
import { formatDuration, plural } from './calendar-data';

interface DayPanelProps {
    eyebrow: string;
    title: string;
    videos: Video[];
    emptyText: string;
}

function timeOfDay(video: Video): string | null {
    if (!video.recorded_at || isDateOnly(video.recorded_at)) return null;
    const date = parseRecordedAt(video.recorded_at);
    return date ? date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
}

/** The videos of the selected day (or the undated ones), beside the calendar. */
export default function DayPanel({ eyebrow, title, videos, emptyText }: DayPanelProps) {
    const seconds = videos.reduce((sum, v) => sum + (v.duration_sec ?? 0), 0);
    return (
        <div className="rounded-lg border p-4">
            <p className="text-xs text-muted-foreground">{eyebrow}</p>
            <h2 className="mt-0.5 text-base font-semibold text-zinc-900 dark:text-zinc-50">{title}</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
                {videos.length === 0 ? 'No videos' : plural(videos.length, 'video')}
                {seconds > 0 && ` · ${formatDuration(seconds)}`}
            </p>
            {videos.length === 0 ? (
                <p className="mt-4 text-[13px] text-muted-foreground">{emptyText}</p>
            ) : (
                <ul className="mt-4 flex flex-col gap-1">
                    {videos.map((video) => {
                        const time = timeOfDay(video);
                        return (
                            <li key={video.id}>
                                <Link
                                    href={`/videos/${video.id}`}
                                    className="-mx-2 flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted"
                                >
                                    <div className="relative aspect-video w-20 shrink-0 overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-800">
                                        {video.thumbnail_path ? (
                                            <img
                                                src={videoThumbnailUrl(video)}
                                                alt=""
                                                className="absolute inset-0 h-full w-full bg-black object-contain"
                                            />
                                        ) : (
                                            <CirclePlayIcon className="absolute inset-0 m-auto size-5 text-zinc-300 dark:text-zinc-600" />
                                        )}
                                        {video.duration_sec ? (
                                            <span className="absolute bottom-1 right-1 rounded-sm bg-black/70 px-1 font-mono text-[10px] leading-3.5 text-white">
                                                {formatSeconds(video.duration_sec)}
                                            </span>
                                        ) : null}
                                    </div>
                                    <div className="min-w-0">
                                        <p className="truncate text-[13px] text-zinc-900 dark:text-zinc-100">{video.title ?? video.filename}</p>
                                        {time && <p className="text-xs text-muted-foreground">{time}</p>}
                                    </div>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
