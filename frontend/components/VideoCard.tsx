'use client';

import Link from 'next/link';
import type { Video } from '@/lib/types';
import { videoThumbnailUrl } from '@/lib/api';
import TagChip from '@/components/TagChip';
import { formatRecordedAt } from '@/lib/dates';
import { formatSeconds } from '@/lib/time';
import { CheckIcon, CircleAlertIcon, CirclePlayIcon, ClockIcon, Loader2Icon } from 'lucide-react';

interface VideoCardProps {
    video: Video;
    searchQuery?: string;
    editMode?: boolean;
    selected?: boolean;
    onToggleSelect?: () => void;
    showTags?: boolean;
    showTagColors?: boolean;
}

function formatDuration(seconds: number | null): string {
    if (!seconds) return 'Unknown';
    return formatSeconds(seconds);
}

function getTranscriptExcerpt(transcript: string | null, query?: string): string {
    if (!transcript) return 'No transcript available';

    if (query && query.length > 0) {
        const lowerTranscript = transcript.toLowerCase();
        const lowerQuery = query.toLowerCase();
        const index = lowerTranscript.indexOf(lowerQuery);

        if (index !== -1) {
            const start = Math.max(0, index - 50);
            const end = Math.min(transcript.length, index + query.length + 50);
            const excerpt = transcript.slice(start, end);
            return (start > 0 ? '...' : '') + excerpt + (end < transcript.length ? '...' : '');
        }
    }

    return transcript.length > 120 ? transcript.slice(0, 120) + '...' : transcript;
}

function highlightQuery(text: string, query?: string): React.ReactNode {
    if (!query || query.length === 0) return text;

    const parts = text.split(new RegExp(`(${query})`, 'gi'));
    return parts.map((part, index) =>
        part.toLowerCase() === query.toLowerCase() ? (
            <mark key={index} className="bg-yellow-200 dark:bg-yellow-800">
                {part}
            </mark>
        ) : (
            part
        )
    );
}

export default function VideoCard({
    video,
    searchQuery,
    editMode,
    selected,
    onToggleSelect,
    showTags = true,
    showTagColors = true,
}: VideoCardProps) {
    const excerpt = getTranscriptExcerpt(video.transcript_text, searchQuery);
    const thumbnailUrl = video.id ? videoThumbnailUrl(video) : null;

    const borderClass = editMode && selected
        ? 'border-blue-500 dark:border-blue-400'
        : 'border-zinc-200 hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600';

    const cardContent = (
        <div className={`group flex h-full flex-col overflow-hidden rounded-lg border bg-white transition-colors dark:bg-zinc-900 ${borderClass}`}>
            {/* Thumbnail */}
            <div className={`relative aspect-video w-full overflow-hidden ${thumbnailUrl && video.thumbnail_path ? 'bg-black' : 'bg-zinc-100 dark:bg-zinc-800'}`}>
                {editMode && (
                    <div className="absolute right-2 top-2 z-10">
                        {selected ? (
                            <div className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-500">
                                <CheckIcon className="h-3 w-3 text-white" />
                            </div>
                        ) : (
                            <div className="h-5 w-5 rounded-full border-2 border-white bg-black/30" />
                        )}
                    </div>
                )}

                {thumbnailUrl && video.thumbnail_path ? (
                    <img
                        src={thumbnailUrl}
                        alt={video.title ?? video.filename}
                        className="absolute inset-0 h-full w-full object-contain"
                    />
                ) : (
                    <div className="absolute inset-0 flex items-center justify-center">
                        <CirclePlayIcon className="h-10 w-10 text-zinc-300 dark:text-zinc-600" />
                    </div>
                )}

                {/* Duration badge */}
                {video.duration_sec && (
                    <div className="absolute bottom-2 right-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">
                        {formatDuration(video.duration_sec)}
                    </div>
                )}
            </div>

            {/* Content */}
            <div className="flex flex-1 flex-col p-4">
                <h3 className="mb-1 line-clamp-1 text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {video.title ?? video.filename}
                </h3>
                <p className="mb-3 text-xs text-zinc-400 dark:text-zinc-500">
                    {formatRecordedAt(video.recorded_at)}
                </p>
                {video.transcript_status === 'processing' ? (
                    <p className="flex min-h-[2lh] items-start gap-1.5 text-xs italic text-zinc-400 dark:text-zinc-500">
                        <Loader2Icon className="mt-px h-3.5 w-3.5 shrink-0 animate-spin" />
                        Transcribing…
                    </p>
                ) : video.transcript_status === 'queued' ? (
                    <p className="flex min-h-[2lh] items-start gap-1.5 text-xs italic text-zinc-400 dark:text-zinc-500">
                        <ClockIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                        Waiting to transcribe
                    </p>
                ) : video.transcript_status === 'failed' ? (
                    <p className="flex min-h-[2lh] items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
                        <CircleAlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                        Transcription failed
                    </p>
                ) : !video.transcript_text?.trim() ? (
                    <p className="min-h-[2lh] text-xs italic text-zinc-400 dark:text-zinc-500">
                        No speech detected
                    </p>
                ) : (
                    <p className="line-clamp-2 min-h-[2lh] text-xs text-zinc-500 dark:text-zinc-400">
                        {highlightQuery(excerpt, searchQuery)}
                    </p>
                )}
                {showTags && video.tags.length > 0 && (
                    <div className="mt-auto flex flex-wrap gap-1 pt-3">
                        {video.tags.map((tag) => (
                            <TagChip key={tag.id} name={tag.name} color={tag.color} size="sm" plain={!showTagColors} />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );

    if (editMode) {
        return (
            <div className="h-full cursor-pointer" onClick={onToggleSelect}>
                {cardContent}
            </div>
        );
    }

    return (
        <Link
            href={`/videos/${video.id}`}
            className="block h-full"
            onClick={() => {
                const el = document.getElementById('main-scroll');
                if (el) sessionStorage.setItem('homeScrollY', String(el.scrollTop));
            }}
        >
            {cardContent}
        </Link>
    );
}
