'use client';

import { useEffect, useRef, useState, useMemo } from 'react';
import VideoCard from '@/components/VideoCard';
import TagChip from '@/components/TagChip';
import TagManagerModal from '@/components/TagManagerModal';
import BulkTagPopover from '@/components/BulkTagPopover';
import DateRail from '@/components/DateRail';
import { getVideos, getScanStatus, triggerScan, concatenateVideos } from '@/lib/api';
import type { Tag, Video } from '@/lib/types';
import { formatRecordedAt } from '@/lib/dates';
import { EllipsisIcon, FunnelIcon, GripVerticalIcon, PencilIcon, SearchIcon, TagIcon } from 'lucide-react';
import { useGridViewPrefs } from '@/lib/view-prefs';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SimpleTooltip } from '@/components/simple-tooltip';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

function sharedPrefix(names: string[]): string {
    if (!names.length) return '';
    let prefix = names[0].replace(/\.[^.]+$/, '');
    for (const name of names.slice(1)) {
        const stem = name.replace(/\.[^.]+$/, '');
        while (prefix.length > 0 && stem.indexOf(prefix) !== 0)
            prefix = prefix.slice(0, -1);
    }
    return prefix.replace(/[-_\s]+$/, '') || names[0].replace(/\.[^.]+$/, '');
}

export default function Home() {
    const [videos, setVideos] = useState<Video[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [backendDown, setBackendDown] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeTagIds, setActiveTagIds] = useState<Set<number>>(new Set());
    const [showFilters, setShowFilters] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [scanMessage, setScanMessage] = useState<string | null>(null);
    const [scanActive, setScanActive] = useState(false);

    const [editMode, setEditMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
    const [showJoinModal, setShowJoinModal] = useState(false);
    const [joinFilename, setJoinFilename] = useState('');
    const [joinTitle, setJoinTitle] = useState('');
    const [joinOrder, setJoinOrder] = useState<number[]>([]);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [isJoining, setIsJoining] = useState(false);
    const [joinError, setJoinError] = useState<string | null>(null);
    const [showTagManager, setShowTagManager] = useState(false);
    const [viewPrefs, setViewPrefs] = useGridViewPrefs();
    const toolbarRef = useRef<HTMLDivElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const [toolbarHeight, setToolbarHeight] = useState(56);

    // The date rail sticks just below the toolbar, which grows when the tag filter row opens.
    useEffect(() => {
        const toolbar = toolbarRef.current;
        if (!toolbar) return;
        const observer = new ResizeObserver(() => setToolbarHeight(toolbar.offsetHeight));
        observer.observe(toolbar);
        return () => observer.disconnect();
    }, []);

    async function fetchVideos() {
        try {
            setLoading(true);
            const data = await getVideos();
            setVideos(data);
            setError(null);
            setBackendDown(false);
        } catch (err) {
            console.error('Failed to fetch videos:', err);
            if (err instanceof TypeError) {
                setBackendDown(true);
                setError(null);
            } else {
                setBackendDown(false);
                setError('Failed to load videos.');
            }
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        fetchVideos();
        getScanStatus()
            .then((s) => setScanActive(s.active > 0))
            .catch(() => { });
    }, []);

    // Auto-refresh while anything is in flight: videos still being transcribed, or
    // queued scan jobs whose videos haven't been created yet.
    const hasProcessingVideos = videos.some(
        (v) => v.transcript_status === 'processing' || v.transcript_status === 'queued'
    );
    useEffect(() => {
        if (!hasProcessingVideos && !scanActive) return;
        let cancelled = false;
        const interval = setInterval(async () => {
            try {
                const [data, scan] = await Promise.all([getVideos(), getScanStatus()]);
                if (cancelled) return;
                setVideos(data);
                setScanActive(scan.active > 0);
            } catch (err) {
                console.error('Failed to refresh videos:', err);
            }
        }, 5000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [hasProcessingVideos, scanActive]);

    useEffect(() => {
        if (!loading) {
            const saved = sessionStorage.getItem('homeScrollY');
            if (saved) {
                const el = document.getElementById('main-scroll');
                if (el) el.scrollTop = Number(saved);
                sessionStorage.removeItem('homeScrollY');
            }
        }
    }, [loading]);

    async function handleScan() {
        try {
            setScanning(true);
            setScanMessage(null);
            const result = await triggerScan();
            if (result.enqueued > 0) setScanActive(true);
            setScanMessage(
                result.enqueued > 0
                    ? `Found ${result.enqueued} video${result.enqueued === 1 ? '' : 's'} to process. They'll appear here as they're picked up.`
                    : 'No new videos found in the volume.'
            );
        } catch (err) {
            console.error('Scan failed:', err);
            setScanMessage('Scan failed. Please check the backend logs.');
        } finally {
            setScanning(false);
        }
    }

    function exitEditMode() {
        setEditMode(false);
        setSelectedIds(new Set());
    }

    function toggleSelect(id: number) {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    const selectedVideos = useMemo(
        () => videos.filter(v => selectedIds.has(v.id)),
        [videos, selectedIds],
    );

    function mergeUpdatedVideos(updated: Video[]) {
        const byId = new Map(updated.map(v => [v.id, v]));
        setVideos(prev => prev.map(v => byId.get(v.id) ?? v));
    }

    const joinOrderedVideos = useMemo(() => {
        const selectionOrder = [...selectedIds];
        return [...videos]
            .filter(v => selectedIds.has(v.id))
            .sort((a, b) => {
                if (!a.recorded_at && !b.recorded_at)
                    return selectionOrder.indexOf(a.id) - selectionOrder.indexOf(b.id);
                if (!a.recorded_at) return 1;
                if (!b.recorded_at) return -1;
                const dateCmp = a.recorded_at.localeCompare(b.recorded_at);
                if (dateCmp !== 0) return dateCmp;
                return selectionOrder.indexOf(a.id) - selectionOrder.indexOf(b.id);
            });
    }, [videos, selectedIds]);

    // The order shown in the join modal, which the user can rearrange.
    const joinVideos = useMemo(() => {
        const byId = new Map(videos.map(v => [v.id, v]));
        return joinOrder.map(id => byId.get(id)).filter((v): v is Video => !!v);
    }, [videos, joinOrder]);

    function moveJoinVideo(from: number, to: number) {
        setJoinOrder(prev => {
            if (to < 0 || to >= prev.length || from === to) return prev;
            const next = [...prev];
            const [item] = next.splice(from, 1);
            next.splice(to, 0, item);
            return next;
        });
    }

    function openJoinModal() {
        setJoinOrder(joinOrderedVideos.map(v => v.id));
        const prefix = sharedPrefix(joinOrderedVideos.map(v => v.filename));
        setJoinFilename(prefix ? prefix + '_joined.mp4' : 'joined.mp4');
        setJoinTitle('');
        setJoinError(null);
        setShowJoinModal(true);
    }

    async function handleJoin() {
        setIsJoining(true);
        setJoinError(null);
        try {
            await concatenateVideos(joinOrder, joinFilename, joinTitle || undefined);
            setShowJoinModal(false);
            exitEditMode();
            await fetchVideos();
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Join failed';
            setJoinError(msg);
        } finally {
            setIsJoining(false);
        }
    }

    // Tags currently in use, with how many loaded videos carry each one.
    const tagCounts = useMemo(() => {
        const counts = new Map<number, { tag: Tag; count: number }>();
        for (const video of videos) {
            for (const tag of video.tags) {
                const entry = counts.get(tag.id);
                if (entry) entry.count += 1;
                else counts.set(tag.id, { tag, count: 1 });
            }
        }
        return [...counts.values()].sort((a, b) =>
            a.tag.name.localeCompare(b.tag.name, undefined, { sensitivity: 'base' })
        );
    }, [videos]);

    function toggleTagFilter(id: number) {
        setActiveTagIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    const filteredVideos = useMemo(() => {
        // Ignore filters for tags that no longer exist on any video (e.g. after a refresh).
        const tagFilter = [...activeTagIds].filter(id => tagCounts.some(t => t.tag.id === id));
        const byTag = tagFilter.length === 0
            ? videos
            : videos.filter((video) => tagFilter.every(id => video.tags.some(t => t.id === id)));

        if (!searchQuery.trim()) return byTag;

        const query = searchQuery.toLowerCase();
        return byTag.filter((video) => {
            const searchableText = [
                video.filename,
                video.title,
                video.transcript_text,
                video.recorded_at,
                ...video.tags.map(t => t.name),
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();

            return searchableText.includes(query);
        });
    }, [videos, searchQuery, activeTagIds, tagCounts]);

    const hasActiveTagFilter = tagCounts.some(t => activeTagIds.has(t.tag.id));
    const filterButtonLabel =
        (showFilters ? 'Hide tag filters' : 'Show tag filters') + (hasActiveTagFilter ? ' (filter on)' : '');

    return (
        <div className="flex flex-col">
            {/* Search bar + toolbar */}
            <div ref={toolbarRef} className="sticky top-0 z-10 bg-background">
                <div className="flex h-14 items-center gap-3 px-4 pt-2 sm:px-6 lg:px-8">
                    <div className="flex w-full max-w-xl items-center gap-2">
                        <div className="relative flex-1">
                            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                type="search"
                                placeholder="Search transcripts..."
                                aria-label="Search transcripts"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="h-9 pl-9"
                            />
                        </div>
                        {tagCounts.length > 0 && (
                            <SimpleTooltip label={filterButtonLabel}>
                                <Button
                                    variant="ghost"
                                    size="icon-lg"
                                    onClick={() => setShowFilters(v => !v)}
                                    aria-label={filterButtonLabel}
                                    aria-expanded={showFilters}
                                    aria-controls="tag-filter-row"
                                    className={cn(
                                        // Background on hover only, not while the row is open (ghost adds one for aria-expanded).
                                        'aria-expanded:bg-transparent aria-expanded:hover:bg-muted dark:aria-expanded:hover:bg-muted/50',
                                        // Colored whenever a tag filter is narrowing the grid, even with the row hidden.
                                        hasActiveTagFilter
                                            ? 'text-blue-600 hover:text-blue-700 aria-expanded:text-blue-600 dark:text-blue-400 dark:hover:text-blue-300 dark:aria-expanded:text-blue-400'
                                            : showFilters ? 'text-foreground' : 'text-muted-foreground',
                                    )}
                                >
                                    <FunnelIcon fill={hasActiveTagFilter ? 'currentColor' : 'none'} />
                                </Button>
                            </SimpleTooltip>
                        )}
                    </div>

                    <div className="ml-auto flex shrink-0 items-center gap-2">
                        {editMode && (
                            <BulkTagPopover videos={selectedVideos} onUpdated={mergeUpdatedVideos} />
                        )}
                        {editMode && selectedIds.size >= 2 && (
                            <Button onClick={openJoinModal}>
                                Join {selectedIds.size} videos
                            </Button>
                        )}
                        {!editMode && (
                            <Button
                                variant="outline"
                                onClick={() => setShowTagManager(true)}
                            >
                                <TagIcon data-icon="inline-start" />
                                Tags
                            </Button>
                        )}
                        {editMode ? (
                            <Button
                                variant="outline"
                                onClick={exitEditMode}
                            >
                                Done
                            </Button>
                        ) : (
                            <Button
                                variant="outline"
                                onClick={() => setEditMode(true)}
                            >
                                <PencilIcon data-icon="inline-start" />
                                Edit
                            </Button>
                        )}
                        <DropdownMenu>
                            <SimpleTooltip label="View options">
                                <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" size="icon" aria-label="View options">
                                        <EllipsisIcon />
                                    </Button>
                                </DropdownMenuTrigger>
                            </SimpleTooltip>
                            <DropdownMenuContent align="end" className="w-44">
                                <DropdownMenuLabel>View</DropdownMenuLabel>
                                <DropdownMenuCheckboxItem
                                    checked={viewPrefs.showTags}
                                    onCheckedChange={(checked) => setViewPrefs({ showTags: checked })}
                                    onSelect={(e) => e.preventDefault()}
                                >
                                    Show tags
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                    checked={viewPrefs.showTagColors}
                                    onCheckedChange={(checked) => setViewPrefs({ showTagColors: checked })}
                                    onSelect={(e) => e.preventDefault()}
                                >
                                    Show tag colors
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                    checked={viewPrefs.showDateRail}
                                    onCheckedChange={(checked) => setViewPrefs({ showDateRail: checked })}
                                    onSelect={(e) => e.preventDefault()}
                                >
                                    Show date rail
                                </DropdownMenuCheckboxItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>

                {showFilters && tagCounts.length > 0 && (
                    <div id="tag-filter-row" className="flex flex-wrap items-center gap-1.5 px-4 pb-1 pt-2 sm:px-6 lg:px-8">
                        {tagCounts.map(({ tag, count }) => (
                            <TagChip
                                key={tag.id}
                                name={tag.name}
                                color={tag.color}
                                count={count}
                                active={activeTagIds.has(tag.id)}
                                plain={!viewPrefs.showTagColors}
                                onClick={() => toggleTagFilter(tag.id)}
                            />
                        ))}
                        {hasActiveTagFilter && (
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => setActiveTagIds(new Set())}
                                className="ml-1 text-muted-foreground"
                            >
                                Clear
                            </Button>
                        )}
                    </div>
                )}
            </div>

            <main className="flex-1">
                <div className="px-4 py-4 sm:px-6 lg:px-8">
                    {loading && (
                        <div className="flex min-h-64 items-center justify-center">
                            <p className="text-sm text-zinc-400">Loading...</p>
                        </div>
                    )}

                    {backendDown && !loading && (
                        <div className="flex min-h-64 items-center justify-center">
                            <div className="max-w-md text-center">
                                <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">
                                    Failed to load videos. Please make sure the backend is running.
                                </p>
                                <Button
                                    variant="outline"
                                    size="lg"
                                    onClick={() => window.location.reload()}
                                >
                                    Retry
                                </Button>
                            </div>
                        </div>
                    )}

                    {error && !loading && (
                        <div className="flex min-h-64 items-center justify-center">
                            <div className="max-w-md text-center">
                                <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">{error}</p>
                                <Button
                                    variant="outline"
                                    size="lg"
                                    onClick={() => window.location.reload()}
                                >
                                    Retry
                                </Button>
                            </div>
                        </div>
                    )}

                    {!loading && !error && !backendDown && filteredVideos.length === 0 && (
                        <div className="flex min-h-64 items-center justify-center">
                            <div className="max-w-md text-center">
                                {searchQuery || hasActiveTagFilter ? (
                                    <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                        {searchQuery
                                            ? <>No videos match &ldquo;{searchQuery}&rdquo;{hasActiveTagFilter && ' with the selected tags'}.</>
                                            : 'No videos have all of the selected tags.'}
                                    </p>
                                ) : (
                                    <>
                                        <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">
                                            No videos in the database yet.
                                        </p>
                                        <Button
                                            variant="outline"
                                            size="lg"
                                            onClick={handleScan}
                                            disabled={scanning}
                                        >
                                            {scanning ? 'Scanning…' : 'Fetch videos from volume'}
                                        </Button>
                                        {scanMessage && (
                                            <p className="mt-3 text-xs text-zinc-400 dark:text-zinc-500">{scanMessage}</p>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>
                    )}

                    {!loading && !error && filteredVideos.length > 0 && (
                        <div className="flex items-start gap-4">
                            <div className="min-w-0 flex-1">
                                <div className="mb-6">
                                    <p className="text-xs text-zinc-400 dark:text-zinc-500">
                                        {filteredVideos.length} {filteredVideos.length === 1 ? 'video' : 'videos'}
                                        {searchQuery && ` matching "${searchQuery}"`}
                                        {hasActiveTagFilter && ` tagged ${tagCounts.filter(t => activeTagIds.has(t.tag.id)).map(t => t.tag.name).join(' + ')}`}
                                        {editMode && selectedIds.size > 0 && ` · ${selectedIds.size} selected`}
                                    </p>
                                </div>

                                <div ref={gridRef} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                                    {filteredVideos.map((video) => (
                                        <VideoCard
                                            key={video.id}
                                            video={video}
                                            searchQuery={searchQuery}
                                            editMode={editMode}
                                            selected={selectedIds.has(video.id)}
                                            onToggleSelect={() => toggleSelect(video.id)}
                                            showTags={viewPrefs.showTags}
                                            showTagColors={viewPrefs.showTagColors}
                                        />
                                    ))}
                                </div>
                            </div>
                            {viewPrefs.showDateRail && (
                                <DateRail
                                    videos={filteredVideos}
                                    gridRef={gridRef}
                                    topOffset={toolbarHeight}
                                    className="sticky hidden sm:flex"
                                    style={{ top: toolbarHeight + 8, height: `calc(100vh - ${toolbarHeight + 24}px)` }}
                                />
                            )}
                        </div>
                    )}
                </div>
            </main>

            {/* Join modal */}
            <Dialog
                open={showJoinModal}
                onOpenChange={(open) => {
                    if (!isJoining) setShowJoinModal(open);
                }}
            >
                <DialogContent className="sm:max-w-md" showCloseButton={!isJoining}>
                    <DialogHeader>
                        <DialogTitle>Join Videos</DialogTitle>
                        <DialogDescription className="text-xs">
                            Videos will be joined in this order. Drag to rearrange.
                        </DialogDescription>
                    </DialogHeader>

                    <div>
                        <ol className="mb-5 space-y-1.5">
                            {joinVideos.map((v, i) => (
                                <li
                                    key={v.id}
                                    draggable={!isJoining}
                                    onDragStart={(e) => {
                                        setDragIndex(i);
                                        e.dataTransfer.effectAllowed = 'move';
                                    }}
                                    onDragOver={(e) => {
                                        if (dragIndex === null) return;
                                        e.preventDefault();
                                        if (dragIndex !== i) {
                                            moveJoinVideo(dragIndex, i);
                                            setDragIndex(i);
                                        }
                                    }}
                                    onDragEnd={() => setDragIndex(null)}
                                    onDrop={(e) => e.preventDefault()}
                                    className={cn(
                                        'flex items-center gap-2 rounded-md border border-transparent px-1 py-1 text-sm',
                                        !isJoining && 'cursor-grab active:cursor-grabbing hover:border-zinc-200 dark:hover:border-zinc-700',
                                        dragIndex === i && 'border-zinc-300 bg-zinc-50 opacity-60 dark:border-zinc-600 dark:bg-zinc-800',
                                    )}
                                >
                                    <GripVerticalIcon className="size-4 shrink-0 text-zinc-300 dark:text-zinc-600" />
                                    <span className="w-5 shrink-0 text-zinc-400">{i + 1}.</span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-zinc-800 dark:text-zinc-200">{v.title ?? v.filename}</span>
                                        <span className="text-xs text-zinc-400">{formatRecordedAt(v.recorded_at, { withTime: true })}</span>
                                    </span>
                                </li>
                            ))}
                        </ol>

                        <div className="space-y-3">
                            <label className="block">
                                <span className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                                    New filename
                                </span>
                                <Input
                                    type="text"
                                    value={joinFilename}
                                    onChange={(e) => setJoinFilename(e.target.value)}
                                    disabled={isJoining}
                                    className="h-9"
                                />
                            </label>
                            <label className="block">
                                <span className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                                    Title <span className="font-normal text-zinc-400">(optional)</span>
                                </span>
                                <Input
                                    type="text"
                                    value={joinTitle}
                                    onChange={(e) => setJoinTitle(e.target.value)}
                                    disabled={isJoining}
                                    className="h-9"
                                />
                            </label>
                        </div>

                        {joinError && (
                            <p className="mt-3 text-xs text-red-600 dark:text-red-400">{joinError}</p>
                        )}
                    </div>

                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setShowJoinModal(false)}
                            disabled={isJoining}
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={handleJoin}
                            disabled={isJoining || !joinFilename.trim()}
                            className="bg-blue-600 text-white hover:bg-blue-700"
                        >
                            {isJoining ? 'Joining…' : 'Join'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <TagManagerModal
                open={showTagManager}
                onClose={(changed) => {
                    setShowTagManager(false);
                    // Renames and deletes change the tags shown on cards and in the filter row.
                    if (changed) getVideos().then(setVideos).catch((err) => console.error('Failed to refresh videos:', err));
                }}
            />
        </div>
    );
}
