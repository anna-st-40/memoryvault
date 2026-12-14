'use client';

import Link from 'next/link';
import type { RagCitation } from '@/lib/types';
import { formatRecordedAt } from '@/lib/dates';
import { formatMs, formatSeconds } from '@/lib/time';
import { CirclePlayIcon } from 'lucide-react';

interface CitationCardProps {
    citation: RagCitation;
    index: number;
}

function truncateSnippet(text: string, max = 200): string {
    if (text.length <= max) return text;
    return text.slice(0, max).trimEnd() + '…';
}

export default function CitationCard({ citation, index }: CitationCardProps) {
    const thumbnailUrl = citation.thumbnail_url
        ? `/api${citation.thumbnail_url}`
        : null;
    const startTime = formatMs(citation.start_ms);
    const endTime = formatMs(citation.end_ms);
    const duration = citation.duration_sec != null ? formatSeconds(Math.round(citation.duration_sec)) : null;
    const matchPct = Math.round(citation.score * 100);

    return (
        <Link href={citation.video_url}>
            <div className="group flex gap-3 overflow-hidden rounded-lg border border-zinc-200 bg-white p-3 transition-colors hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600">
                {/* Thumbnail */}
                <div className={`relative h-16 w-28 shrink-0 overflow-hidden rounded ${thumbnailUrl ? 'bg-black' : 'bg-zinc-100 dark:bg-zinc-800'}`}>
                    {thumbnailUrl ? (
                        <img
                            src={thumbnailUrl}
                            alt={citation.video_title}
                            className="absolute inset-0 h-full w-full object-contain"
                        />
                    ) : (
                        <div className="absolute inset-0 flex items-center justify-center">
                            <CirclePlayIcon className="h-6 w-6 text-zinc-300 dark:text-zinc-600" />
                        </div>
                    )}
                    {duration && (
                        <div className="absolute bottom-1 right-1 rounded bg-black/60 px-1 py-0.5 text-[10px] text-white">
                            {duration}
                        </div>
                    )}
                </div>

                {/* Content */}
                <div className="min-w-0 flex-1">
                    <div className="mb-0.5 flex items-start justify-between gap-2">
                        <span className="line-clamp-1 text-sm font-medium text-zinc-900 group-hover:text-zinc-700 dark:text-zinc-50 dark:group-hover:text-zinc-200">
                            {index}. {citation.video_title}
                        </span>
                        <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                            {matchPct}% match
                        </span>
                    </div>

                    <p className="mb-1 text-xs text-zinc-400 dark:text-zinc-500">
                        {formatRecordedAt(citation.recorded_at)} · {startTime}–{endTime}
                    </p>

                    <p className="line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">
                        {truncateSnippet(citation.snippet)}
                    </p>
                </div>
            </div>
        </Link>
    );
}
