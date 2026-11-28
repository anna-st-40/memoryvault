'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2Icon } from 'lucide-react';
import { createTag, deleteTag, getTags, updateTag } from '@/lib/api';
import { suggestTagColor, type TagColorKey } from '@/lib/tag-colors';
import TagColorPicker from '@/components/TagColorPicker';
import type { TagWithCount } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { SimpleTooltip } from '@/components/simple-tooltip';

interface TagManagerModalProps {
    open: boolean;
    /** Called when the dialog closes; `changed` is true if any tag was created, renamed or deleted. */
    onClose: (changed: boolean) => void;
}

function errorMessage(err: unknown, fallback: string): string {
    if (err instanceof Error && err.message.includes('(409)')) return 'A tag with that name already exists.';
    if (err instanceof Error && err.message.includes('(422)')) return 'Tag names must be 1–50 characters.';
    return fallback;
}

export default function TagManagerModal({ open, onClose }: TagManagerModalProps) {
    const [tags, setTags] = useState<TagWithCount[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [newName, setNewName] = useState('');
    // null until the user picks one; until then the suggested (least-used) color is shown and used.
    const [newColor, setNewColor] = useState<TagColorKey | null>(null);
    const [creating, setCreating] = useState(false);
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editName, setEditName] = useState('');
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
    const suggestedColor = useMemo(() => suggestTagColor(tags.map((t) => t.color)), [tags]);
    const changed = useRef(false);
    // Escape unmounts the rename input, which can fire its blur; this stops that blur from saving.
    const renameCancelled = useRef(false);

    useEffect(() => {
        if (!open) return;
        getTags()
            .then(setTags)
            .catch((err) => {
                console.error('Failed to load tags:', err);
                setError('Failed to load tags.');
            })
            .finally(() => setLoading(false));
    }, [open]);

    function close() {
        const wasChanged = changed.current;
        // Reset for the next open.
        changed.current = false;
        setLoading(true);
        setError(null);
        setNewName('');
        setNewColor(null);
        setEditingId(null);
        setConfirmDeleteId(null);
        onClose(wasChanged);
    }

    async function refresh() {
        changed.current = true;
        try {
            setTags(await getTags());
        } catch (err) {
            console.error('Failed to load tags:', err);
            setError('Failed to load tags.');
        }
    }

    async function handleCreate(e: React.FormEvent) {
        e.preventDefault();
        if (!newName.trim() || creating) return;
        setCreating(true);
        setError(null);
        try {
            await createTag(newName, newColor ?? suggestedColor);
            setNewName('');
            setNewColor(null);
            await refresh();
        } catch (err) {
            setError(errorMessage(err, 'Failed to create tag.'));
        } finally {
            setCreating(false);
        }
    }

    async function handleRename(tag: TagWithCount) {
        const name = editName.trim();
        setEditingId(null);
        if (renameCancelled.current || !name || name === tag.name) return;
        setError(null);
        try {
            await updateTag(tag.id, { name });
            await refresh();
        } catch (err) {
            setError(errorMessage(err, 'Failed to rename tag.'));
        }
    }

    async function handleColorChange(tag: TagWithCount, color: TagColorKey) {
        if (color === tag.color) return;
        setError(null);
        setTags((prev) => prev.map((t) => (t.id === tag.id ? { ...t, color } : t)));
        try {
            await updateTag(tag.id, { color });
            await refresh();
        } catch (err) {
            setError(errorMessage(err, 'Failed to change tag color.'));
            await refresh();
        }
    }

    async function handleDelete(tag: TagWithCount) {
        setConfirmDeleteId(null);
        setError(null);
        try {
            await deleteTag(tag.id);
            await refresh();
        } catch (err) {
            setError(errorMessage(err, 'Failed to delete tag.'));
        }
    }

    return (
        <Dialog open={open} onOpenChange={(o) => !o && close()}>
            <DialogContent
                className="flex max-h-[80vh] flex-col sm:max-w-md"
                onEscapeKeyDown={(e) => {
                    // Escape while renaming cancels only the rename, not the whole dialog.
                    if (editingId !== null) {
                        e.preventDefault();
                        renameCancelled.current = true;
                        setEditingId(null);
                    }
                }}
            >
                <DialogHeader>
                    <DialogTitle>Tags</DialogTitle>
                </DialogHeader>

                <div>
                    <form onSubmit={handleCreate} className="flex items-center gap-2">
                        <TagColorPicker
                            value={newColor ?? suggestedColor}
                            onChange={setNewColor}
                            label="Color for the new tag"
                        />
                        <Input
                            autoFocus
                            type="text"
                            value={newName}
                            onChange={(e) => setNewName(e.target.value)}
                            placeholder="New tag name"
                            maxLength={50}
                            className="h-9 flex-1"
                        />
                        <Button
                            type="submit"
                            size="lg"
                            disabled={creating || !newName.trim()}
                            className="bg-blue-600 text-white hover:bg-blue-700"
                        >
                            {creating ? 'Creating…' : 'Create'}
                        </Button>
                    </form>

                    {error && <p className="mt-3 text-xs text-red-600 dark:text-red-400">{error}</p>}
                </div>

                <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
                    {loading ? (
                        <p className="text-sm text-muted-foreground">Loading...</p>
                    ) : tags.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No tags yet.</p>
                    ) : (
                        <ul className="divide-y rounded-lg border">
                            {tags.map((tag) => (
                                <li key={tag.id} className="flex h-11 items-center gap-2 pl-1.5 pr-3">
                                    <TagColorPicker
                                        size="sm"
                                        value={tag.color}
                                        onChange={(color) => handleColorChange(tag, color)}
                                        label={`Color for "${tag.name}"`}
                                    />
                                    {editingId === tag.id ? (
                                        <Input
                                            autoFocus
                                            type="text"
                                            value={editName}
                                            maxLength={50}
                                            onChange={(e) => setEditName(e.target.value)}
                                            onBlur={() => handleRename(tag)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') e.currentTarget.blur();
                                            }}
                                            className="h-8 flex-1"
                                        />
                                    ) : (
                                        <SimpleTooltip label="Rename">
                                            <button
                                                onClick={() => {
                                                    renameCancelled.current = false;
                                                    setEditingId(tag.id);
                                                    setEditName(tag.name);
                                                    setConfirmDeleteId(null);
                                                }}
                                                className="min-w-0 flex-1 truncate text-left text-sm hover:text-muted-foreground"
                                            >
                                                {tag.name}
                                            </button>
                                        </SimpleTooltip>
                                    )}
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {tag.video_count} {tag.video_count === 1 ? 'video' : 'videos'}
                                    </span>
                                    {confirmDeleteId === tag.id ? (
                                        <span className="flex shrink-0 items-center gap-1">
                                            <Button variant="destructive" size="xs" onClick={() => handleDelete(tag)}>
                                                Delete
                                            </Button>
                                            <Button variant="ghost" size="xs" onClick={() => setConfirmDeleteId(null)}>
                                                Cancel
                                            </Button>
                                        </span>
                                    ) : (
                                        <SimpleTooltip label="Delete tag">
                                            <Button
                                                variant="ghost"
                                                size="icon-xs"
                                                onClick={() => setConfirmDeleteId(tag.id)}
                                                aria-label="Delete tag"
                                                className="text-muted-foreground hover:text-red-500 dark:hover:text-red-400"
                                            >
                                                <Trash2Icon />
                                            </Button>
                                        </SimpleTooltip>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
