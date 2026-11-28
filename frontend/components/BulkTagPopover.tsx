'use client';

import { useMemo, useState } from 'react';
import { CheckIcon, MinusIcon, PlusIcon, TagIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { bulkTagVideos, getTags } from '@/lib/api';
import { tagColor } from '@/lib/tag-colors';
import { cn } from '@/lib/utils';
import type { TagWithCount, Video } from '@/lib/types';

interface BulkTagPopoverProps {
    /** The selected videos the tags apply to. */
    videos: Video[];
    /** Called with the videos as the server returned them after each change. */
    onUpdated: (videos: Video[]) => void;
}

type Coverage = 'all' | 'some' | 'none';

function normalize(name: string): string {
    return name.split(/\s+/).filter(Boolean).join(' ');
}

/**
 * Toolbar button for edit mode: tick a tag to add it to every selected video, or untick it to remove it
 * from all of them. Typing a name that doesn't exist yet offers to create it.
 */
export default function BulkTagPopover({ videos, onUpdated }: BulkTagPopoverProps) {
    const [open, setOpen] = useState(false);
    const [allTags, setAllTags] = useState<TagWithCount[]>([]);
    const [query, setQuery] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function loadTags() {
        getTags()
            .then(setAllTags)
            .catch((err) => {
                console.error('Failed to load tags:', err);
                setError('Failed to load tags.');
            });
    }

    const coverage = useMemo(() => {
        const counts = new Map<number, number>();
        for (const video of videos) {
            for (const tag of video.tags) counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1);
        }
        return (tagId: number): Coverage => {
            const n = counts.get(tagId) ?? 0;
            if (n === 0) return 'none';
            return n === videos.length ? 'all' : 'some';
        };
    }, [videos]);

    const needle = normalize(query).toLowerCase();
    const matches = allTags.filter((t) => t.name.toLowerCase().includes(needle));
    const canCreate = needle !== '' && !allTags.some((t) => t.name.toLowerCase() === needle);

    async function apply(tag: { tagId: number } | { name: string }, remove: boolean) {
        if (busy || videos.length === 0) return;
        setBusy(true);
        setError(null);
        try {
            const updated = await bulkTagVideos(videos.map((v) => v.id), tag, remove);
            onUpdated(updated);
            if ('name' in tag) setQuery('');
            setAllTags(await getTags());
        } catch (err) {
            console.error('Failed to update tags:', err);
            setError('Failed to update tags.');
        } finally {
            setBusy(false);
        }
    }

    function toggle(tag: TagWithCount) {
        // Partly-applied tags get added to the rest first; a second click removes them from all.
        apply({ tagId: tag.id }, coverage(tag.id) === 'all');
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const exact = allTags.find((t) => t.name.toLowerCase() === needle);
        if (exact) {
            if (coverage(exact.id) !== 'all') apply({ tagId: exact.id }, false);
        } else if (canCreate) {
            apply({ name: normalize(query) }, false);
        }
    }

    const count = videos.length;

    return (
        <Popover
            open={open}
            onOpenChange={(o) => {
                setOpen(o);
                if (o) {
                    setQuery('');
                    setError(null);
                    loadTags();
                }
            }}
        >
            <PopoverTrigger asChild>
                <Button variant="outline" disabled={count === 0}>
                    <TagIcon data-icon="inline-start" />
                    {count === 0 ? 'Tag' : `Tag ${count} ${count === 1 ? 'video' : 'videos'}`}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 gap-1.5 p-1.5">
                <Input
                    autoFocus
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="Find or create a tag…"
                    aria-label="Find or create a tag"
                    maxLength={50}
                    className="h-8"
                />

                <div role="group" aria-label="Tags" className="max-h-64 overflow-y-auto">
                    {matches.map((tag) => {
                        const state = coverage(tag.id);
                        return (
                            <button
                                key={tag.id}
                                type="button"
                                role="menuitemcheckbox"
                                aria-checked={state === 'all' ? true : state === 'some' ? 'mixed' : false}
                                disabled={busy}
                                onClick={() => toggle(tag)}
                                className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-wait disabled:opacity-60"
                            >
                                <span
                                    aria-hidden
                                    className={cn(
                                        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
                                        state !== 'none' && 'border-primary bg-primary text-primary-foreground',
                                    )}
                                >
                                    {state === 'all' && <CheckIcon className="size-3" />}
                                    {state === 'some' && <MinusIcon className="size-3" />}
                                </span>
                                <span
                                    aria-hidden
                                    className="size-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: tagColor(tag.color).hex }}
                                />
                                <span className="truncate">{tag.name}</span>
                            </button>
                        );
                    })}

                    {canCreate && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => apply({ name: normalize(query) }, false)}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-wait disabled:opacity-60"
                        >
                            <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate">
                                Create <span className="font-medium">&ldquo;{normalize(query)}&rdquo;</span>
                            </span>
                        </button>
                    )}

                    {matches.length === 0 && !canCreate && (
                        <p className="px-2 py-1.5 text-sm text-muted-foreground">
                            {allTags.length === 0 ? 'Type a name to create a tag.' : 'No matching tags.'}
                        </p>
                    )}
                </div>

                {error && <p className="px-2 pb-1 text-xs text-destructive">{error}</p>}
            </PopoverContent>
        </Popover>
    );
}
