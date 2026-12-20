'use client';

import { useEffect, useState, useRef } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import VideoPlayer, { type VideoPlayerRef } from '@/components/VideoPlayer';
import TranscriptDisplay from '@/components/TranscriptDisplay';
import VideoTagEditor from '@/components/VideoTagEditor';
import { getVideo, getVideoTranscriptSegments, updateVideo, retranscribeVideo, getRetranscribeJob, setVideoThumbnail } from '@/lib/api';
import type { Video, TranscriptSegment } from '@/lib/types';
import { formatRecordedAt } from '@/lib/dates';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CheckIcon, ChevronLeftIcon, ClockIcon, ImageIcon, Loader2Icon, MoreHorizontalIcon, RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SimpleTooltip } from '@/components/simple-tooltip';

export default function VideoDetailPage() {
    const params = useParams();
    const searchParams = useSearchParams();
    const videoId = Number(params.id);

    const fromSearch = searchParams.get('from') === 'search';
    const searchQuery = searchParams.get('q') ?? '';
    const backHref = fromSearch ? `/search?q=${encodeURIComponent(searchQuery)}` : '/';
    const backLabel = fromSearch ? 'Search results' : 'All videos';

    const [video, setVideo] = useState<Video | null>(null);
    const [segments, setSegments] = useState<TranscriptSegment[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [currentTime, setCurrentTime] = useState(0);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [editedTitle, setEditedTitle] = useState('');
    const [isSavingTitle, setIsSavingTitle] = useState(false);
    const [retranscribeStatus, setRetranscribeStatus] = useState<string | null>(null);
    const [isRetranscribing, setIsRetranscribing] = useState(false);
    const [retranscribeJobId, setRetranscribeJobId] = useState<number | null>(null);
    const [videoMenuOpen, setVideoMenuOpen] = useState(false);
    const [thumbnailStatus, setThumbnailStatus] = useState<'idle' | 'saving' | 'done' | 'error'>('idle');
    const videoPlayerRef = useRef<VideoPlayerRef>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        async function fetchVideoData() {
            try {
                setLoading(true);
                const [videoData, segmentsData] = await Promise.all([
                    getVideo(videoId),
                    getVideoTranscriptSegments(videoId),
                ]);
                setVideo(videoData);
                setSegments(segmentsData);
                setError(null);
            } catch (err) {
                console.error('Failed to fetch video data:', err);
                setError('Failed to load video. Please try again.');
            } finally {
                setLoading(false);
            }
        }

        if (videoId) {
            fetchVideoData();
        }
    }, [videoId]);

    // While the worker is still transcribing, poll until the transcript lands.
    const transcriptStatus = video?.transcript_status;
    useEffect(() => {
        if (transcriptStatus !== 'processing' && transcriptStatus !== 'queued') return;
        let cancelled = false;
        const interval = setInterval(async () => {
            try {
                const videoData = await getVideo(videoId);
                if (cancelled) return;
                if (videoData.transcript_status === 'processing' || videoData.transcript_status === 'queued') {
                    setVideo((v) => (v ? { ...v, transcript_status: videoData.transcript_status } : v));
                    return;
                }
                const segmentsData = await getVideoTranscriptSegments(videoId);
                if (cancelled) return;
                setVideo(videoData);
                setSegments(segmentsData);
            } catch (err) {
                console.error('Failed to poll transcript status:', err);
            }
        }, 5000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [transcriptStatus, videoId]);

    // Seek to ?t=<ms> timestamp from citation deep-links
    useEffect(() => {
        if (!video) return;
        const tParam = searchParams.get('t');
        if (!tParam) return;
        const ms = parseInt(tParam, 10);
        if (!isNaN(ms) && ms >= 0) {
            setCurrentTime((ms + 100) / 1000);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [video]);

    // Handle global spacebar to control video playback
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Only handle spacebar if not in an input/textarea
            if (e.key === ' ' &&
                !(e.target instanceof HTMLInputElement) &&
                !(e.target instanceof HTMLTextAreaElement)) {
                e.preventDefault();
                e.stopPropagation();
                videoPlayerRef.current?.togglePlayPause();
            }
        };

        // Use capture phase to intercept before video element gets the event
        document.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('keydown', handleKeyDown, true);
        };
    }, []);

    const handleSegmentClick = (startMs: number) => {
        // Add a small offset (100ms) to ensure we land inside the segment
        // rather than exactly at the boundary where floating point issues can occur
        setCurrentTime((startMs + 100) / 1000);
    };

    const startEditingTitle = () => {
        if (!video) return;
        setEditedTitle(video.title ?? video.filename);
        setIsEditingTitle(true);
    };

    const cancelEditingTitle = () => {
        setIsEditingTitle(false);
        setEditedTitle('');
    };

    const saveTitle = async () => {
        if (!video || !editedTitle.trim() || editedTitle === video.title) {
            cancelEditingTitle();
            return;
        }

        try {
            setIsSavingTitle(true);
            const updatedVideo = await updateVideo(videoId, { title: editedTitle.trim() });
            setVideo(updatedVideo);
            setIsEditingTitle(false);
            setEditedTitle('');
        } catch (err) {
            console.error('Failed to update video title:', err);
            alert('Failed to update title. Please try again.');
        } finally {
            setIsSavingTitle(false);
        }
    };

    const handleRetranscribe = async () => {
        setIsRetranscribing(true);
        setRetranscribeStatus(null);
        try {
            const job = await retranscribeVideo(videoId);
            setRetranscribeJobId(job.id);
            setVideo((v) => (v && v.transcript_status === 'failed' ? { ...v, transcript_status: 'processing' } : v));
            setRetranscribeStatus('Queued — the transcript will refresh when done');
        } catch {
            setRetranscribeStatus('Failed to queue re-transcription');
            setIsRetranscribing(false);
        }
    };

    const handleSetThumbnail = async () => {
        const time = videoPlayerRef.current?.getFrameTime() ?? currentTime;
        setThumbnailStatus('saving');
        try {
            setVideo(await setVideoThumbnail(videoId, time));
            // Show the confirmation for a moment, then get out of the way.
            setThumbnailStatus('done');
            setTimeout(() => setVideoMenuOpen(false), 900);
        } catch (err) {
            console.error('Failed to set thumbnail:', err);
            setThumbnailStatus('error');
        }
    };

    // Poll the queued re-transcription job; reload the transcript once it finishes.
    useEffect(() => {
        if (retranscribeJobId === null) return;
        let cancelled = false;
        const interval = setInterval(async () => {
            try {
                const job = await getRetranscribeJob(retranscribeJobId);
                if (cancelled) return;
                if (job.status === 'processing') {
                    setRetranscribeStatus('Re-transcribing…');
                } else if (job.status === 'done') {
                    const [videoData, segmentsData] = await Promise.all([
                        getVideo(videoId),
                        getVideoTranscriptSegments(videoId),
                    ]);
                    if (cancelled) return;
                    setVideo(videoData);
                    setSegments(segmentsData);
                    setRetranscribeStatus('Transcript updated');
                    setRetranscribeJobId(null);
                    setIsRetranscribing(false);
                } else if (job.status === 'error') {
                    setRetranscribeStatus(`Re-transcription failed: ${job.error_message ?? 'unknown error'}`);
                    setRetranscribeJobId(null);
                    setIsRetranscribing(false);
                }
            } catch (err) {
                console.error('Failed to poll re-transcription job:', err);
            }
        }, 3000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [retranscribeJobId, videoId]);

    // Save title on Enter, cancel on Escape
    const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveTitle();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelEditingTitle();
        }
    };

    // Focus input when entering edit mode for title
    useEffect(() => {
        if (isEditingTitle && titleInputRef.current) {
            titleInputRef.current.focus();
            titleInputRef.current.select();
        }
    }, [isEditingTitle]);

    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-background">
                <p className="text-sm text-zinc-400">Loading...</p>
            </div>
        );
    }

    if (error || !video) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-background">
                <div className="max-w-md text-center">
                    <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">{error ?? 'Video not found.'}</p>
                    <Link
                        href="/"
                        className="inline-block rounded border border-zinc-300 px-4 py-2 text-sm text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-500"
                    >
                        Back to Home
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-1 flex-col bg-background">
            {/* Header/Navigation */}
            <div className="flex h-14 shrink-0 items-center border-b border-zinc-200 px-6 dark:border-zinc-800">
                <Link
                    href={backHref}
                    className="inline-flex items-center gap-1.5 text-sm text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50"
                >
                    <ChevronLeftIcon className="h-4 w-4" />
                    {backLabel}
                </Link>
            </div>

            {/* Main content */}
            <div className="px-6 py-8">
                <div className="mb-6 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        {isEditingTitle ? (
                            <div className="mb-1 flex items-center gap-2">
                                <Input
                                    ref={titleInputRef}
                                    type="text"
                                    value={editedTitle}
                                    onChange={(e) => setEditedTitle(e.target.value)}
                                    onKeyDown={handleTitleKeyDown}
                                    onBlur={saveTitle}
                                    disabled={isSavingTitle}
                                    aria-label="Video title"
                                    className="h-auto flex-1 px-3 py-1.5 text-xl font-semibold md:text-xl"
                                />
                                {isSavingTitle && (
                                    <span className="text-sm text-zinc-400">Saving...</span>
                                )}
                            </div>
                        ) : (
                            <h1
                                onClick={startEditingTitle}
                                className="mb-1 cursor-pointer text-xl font-semibold text-zinc-900 transition-colors hover:text-zinc-600 dark:text-zinc-50 dark:hover:text-zinc-300"
                                title="Click to edit title"
                            >
                                {video.title ?? video.filename}
                            </h1>
                        )}
                        {video.recorded_at && (
                            <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                {formatRecordedAt(video.recorded_at)}
                            </p>
                        )}
                        <VideoTagEditor video={video} onChange={setVideo} />
                    </div>
                    <DropdownMenu
                        open={videoMenuOpen}
                        onOpenChange={(open) => {
                            setVideoMenuOpen(open);
                            if (open) setThumbnailStatus('idle');
                        }}
                    >
                        <SimpleTooltip label="More actions">
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label="Video actions"
                                    className="text-muted-foreground"
                                >
                                    <MoreHorizontalIcon />
                                </Button>
                            </DropdownMenuTrigger>
                        </SimpleTooltip>
                        <DropdownMenuContent align="end" className="w-auto">
                            <DropdownMenuItem
                                disabled={thumbnailStatus === 'saving' || thumbnailStatus === 'done'}
                                onSelect={(e) => {
                                    // Keep the menu open so the progress and result are visible.
                                    e.preventDefault();
                                    handleSetThumbnail();
                                }}
                            >
                                {thumbnailStatus === 'saving' ? (
                                    <Loader2Icon className="animate-spin" />
                                ) : thumbnailStatus === 'done' ? (
                                    <CheckIcon />
                                ) : (
                                    <ImageIcon />
                                )}
                                {thumbnailStatus === 'done'
                                    ? 'Thumbnail updated'
                                    : thumbnailStatus === 'error'
                                        ? 'Couldn’t set thumbnail. Try again'
                                        : 'Use current frame as thumbnail'}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>

                <div className="flex gap-8">
                    {/* Video player */}
                    <div className="flex-1 space-y-4">
                        <VideoPlayer
                            ref={videoPlayerRef}
                            videoPath={`/api/videos/${video.id}/stream`}
                            currentTime={currentTime}
                            onTimeUpdate={setCurrentTime}
                        />
                    </div>

                    {/* Transcript display */}
                    <div className="w-105 shrink-0 sticky top-4 self-start">
                        {video.transcript_status !== 'ready' ? (
                            <div className="rounded border border-zinc-200 p-8 text-center dark:border-zinc-800">
                                {video.transcript_status === 'processing' ? (
                                    <p className="flex items-center justify-center gap-2 text-sm text-zinc-400 dark:text-zinc-500">
                                        <Loader2Icon className="h-4 w-4 animate-spin" />
                                        Transcript still processing…
                                    </p>
                                ) : video.transcript_status === 'queued' ? (
                                    <p className="flex items-center justify-center gap-2 text-sm text-zinc-400 dark:text-zinc-500">
                                        <ClockIcon className="h-4 w-4" />
                                        Waiting to be transcribed…
                                    </p>
                                ) : (
                                    <>
                                        <p className="text-sm text-zinc-400 dark:text-zinc-500">Transcription failed.</p>
                                        <Button
                                            variant="outline"
                                            size="xs"
                                            onClick={handleRetranscribe}
                                            disabled={isRetranscribing}
                                            className="mt-3"
                                        >
                                            {isRetranscribing ? 'Retrying…' : 'Retry'}
                                        </Button>
                                        {retranscribeStatus && !isRetranscribing && (
                                            <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-500">{retranscribeStatus}</p>
                                        )}
                                    </>
                                )}
                            </div>
                        ) : (
                        <TranscriptDisplay
                            segments={segments}
                            currentTime={currentTime}
                            onSegmentClick={handleSegmentClick}
                            onSegmentUpdate={(updatedSegment: TranscriptSegment) => {
                                setSegments(
                                    segments.map((s) =>
                                        s.id === updatedSegment.id ? updatedSegment : s
                                    )
                                );
                            }}
                            onSegmentDelete={(segmentId: number) => {
                                setSegments(segments.filter((s) => s.id !== segmentId));
                            }}
                            actions={
                                <DropdownMenu>
                                    <SimpleTooltip label="More actions">
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label="Transcript actions"
                                                className="text-muted-foreground"
                                            >
                                                <MoreHorizontalIcon />
                                            </Button>
                                        </DropdownMenuTrigger>
                                    </SimpleTooltip>
                                    <DropdownMenuContent align="end" className="w-auto">
                                        <DropdownMenuItem
                                            disabled={isRetranscribing}
                                            onSelect={(e) => {
                                                // Keep the menu open so the spinner is visible.
                                                e.preventDefault();
                                                handleRetranscribe();
                                            }}
                                        >
                                            {isRetranscribing ? (
                                                <Loader2Icon className="animate-spin" />
                                            ) : (
                                                <RefreshCwIcon />
                                            )}
                                            Re-transcribe
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            }
                        />
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
