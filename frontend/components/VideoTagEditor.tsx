'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { PlusIcon } from 'lucide-react';
import TagChip from '@/components/TagChip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { tagColor } from '@/lib/tag-colors';
import { addVideoTag, getTags, removeVideoTag } from '@/lib/api';
import type { Tag, TagWithCount, Video } from '@/lib/types';

interface VideoTagEditorProps {
    video: Video;
    onChange: (video: Video) => void;
}

type Option = { kind: 'existing'; tag: TagWithCount } | { kind: 'create'; name: string };

function normalize(name: string): string {
    return name.split(/\s+/).filter(Boolean).join(' ');
}

export default function VideoTagEditor({ video, onChange }: VideoTagEditorProps) {
    const [allTags, setAllTags] = useState<TagWithCount[]>([]);
    const [isAdding, setIsAdding] = useState(false);
    const [input, setInput] = useState('');
    const [highlighted, setHighlighted] = useState(0);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!isAdding) return;
        inputRef.current?.focus();
        getTags().then(setAllTags).catch((err) => console.error('Failed to load tags:', err));
    }, [isAdding]);

    const options = useMemo<Option[]>(() => {
        const query = normalize(input).toLowerCase();
        const applied = new Set(video.tags.map((t) => t.id));
        const matches = allTags
            .filter((t) => !applied.has(t.id) && t.name.toLowerCase().includes(query))
            .map((tag): Option => ({ kind: 'existing', tag }));
        const exact = query && [...allTags, ...video.tags].some((t) => t.name.toLowerCase() === query);
        return query && !exact ? [...matches, { kind: 'create', name: normalize(input) }] : matches;
    }, [input, allTags, video.tags]);

    function stopAdding() {
        setIsAdding(false);
        setInput('');
    }

    async function add(name: string) {
        if (!name || busy) return;
        setBusy(true);
        setError(null);
        try {
            onChange(await addVideoTag(video.id, name));
            setInput('');
            setHighlighted(0);
            setAllTags(await getTags());
        } catch (err) {
            console.error('Failed to add tag:', err);
            setError('Failed to add tag');
        } finally {
            setBusy(false);
        }
    }

    async function remove(tag: Tag) {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            onChange(await removeVideoTag(video.id, tag.id));
        } catch (err) {
            console.error('Failed to remove tag:', err);
            setError('Failed to remove tag');
        } finally {
            setBusy(false);
        }
    }

    function choose(option: Option | undefined) {
        if (option) add(option.kind === 'existing' ? option.tag.name : option.name);
        else add(normalize(input));
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHighlighted((h) => Math.min(h + 1, options.length - 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlighted((h) => Math.max(h - 1, 0));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(options[highlighted]);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            stopAdding();
        } else if (e.key === 'Backspace' && input === '' && video.tags.length > 0) {
            remove(video.tags[video.tags.length - 1]);
        }
    }

    return (
        <div className="mt-2">
            <div className="flex flex-wrap items-center gap-1.5">
                {video.tags.map((tag) => (
                    <TagChip key={tag.id} name={tag.name} color={tag.color} onRemove={() => remove(tag)} disabled={busy} />
                ))}

                {isAdding ? (
                    <div className="relative">
                        <Input
                            ref={inputRef}
                            type="text"
                            value={input}
                            onChange={(e) => {
                                setInput(e.target.value);
                                setHighlighted(0);
                            }}
                            onKeyDown={handleKeyDown}
                            onBlur={stopAdding}
                            maxLength={50}
                            placeholder="Add a tag…"
                            className="h-6 w-44 rounded-full px-2.5 text-xs md:text-xs"
                        />
                        {options.length > 0 && (
                            <ul className="absolute left-0 top-full z-20 mt-1 max-h-60 w-56 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
                                {options.map((option, i) => (
                                    <li key={option.kind === 'existing' ? option.tag.id : 'create'}>
                                        <button
                                            type="button"
                                            // mousedown fires before the input's blur, so the choice isn't lost
                                            onMouseDown={(e) => {
                                                e.preventDefault();
                                                choose(option);
                                            }}
                                            onMouseEnter={() => setHighlighted(i)}
                                            className={cn(
                                                'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                                                i === highlighted && 'bg-accent text-accent-foreground',
                                            )}
                                        >
                                            {option.kind === 'existing' ? (
                                                <>
                                                    <span className="flex min-w-0 items-center gap-2">
                                                        <span
                                                            aria-hidden
                                                            className="size-2 shrink-0 rounded-full"
                                                            style={{ backgroundColor: tagColor(option.tag.color).hex }}
                                                        />
                                                        <span className="truncate">{option.tag.name}</span>
                                                    </span>
                                                    <span className="text-muted-foreground">{option.tag.video_count}</span>
                                                </>
                                            ) : (
                                                <span className="truncate">
                                                    Create tag <span className="font-medium">&ldquo;{option.name}&rdquo;</span>
                                                </span>
                                            )}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                ) : (
                    <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setIsAdding(true)}
                        className="h-5 rounded-full border-dashed text-muted-foreground"
                    >
                        <PlusIcon data-icon="inline-start" />
                        Tag
                    </Button>
                )}
            </div>
            {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>
    );
}
