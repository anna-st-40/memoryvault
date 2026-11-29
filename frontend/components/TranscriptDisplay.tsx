'use client';

import { useState, useRef, useEffect, type ReactNode } from 'react';
import type { TranscriptSegment } from '@/lib/types';
import { formatMs } from '@/lib/time';
import { updateTranscriptSegment, deleteTranscriptSegment } from '@/lib/api';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Loader2Icon, PencilIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { SimpleTooltip } from '@/components/simple-tooltip';

interface TranscriptDisplayProps {
    segments: TranscriptSegment[];
    currentTime: number;
    onSegmentClick: (startMs: number) => void;
    onSegmentUpdate: (segment: TranscriptSegment) => void;
    onSegmentDelete: (segmentId: number) => void;
    /** Controls rendered on the right side of the header bar. */
    actions?: ReactNode;
}

interface TranscriptSegmentItemProps {
    segment: TranscriptSegment;
    isActive: boolean;
    onClick: () => void;
    onUpdate: (segment: TranscriptSegment) => void;
    onDelete: () => void;
}

function TranscriptSegmentItem({
    segment,
    isActive,
    onClick,
    onUpdate,
    onDelete,
}: TranscriptSegmentItemProps) {
    const [isEditing, setIsEditing] = useState(false);
    const [editedText, setEditedText] = useState(
        segment.corrected_text || segment.original_text
    );
    const [isSaving, setIsSaving] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const itemRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (isEditing && textareaRef.current) {
            textareaRef.current.focus();
            textareaRef.current.select();
        }
    }, [isEditing]);

    // Auto-scroll to active segment
    useEffect(() => {
        if (isActive && itemRef.current) {
            itemRef.current.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
            });
        }
    }, [isActive]);

    const handleSave = async () => {
        if (editedText === (segment.corrected_text || segment.original_text)) {
            setIsEditing(false);
            return;
        }

        setIsSaving(true);
        try {
            const updatedSegment = await updateTranscriptSegment(segment.id, {
                corrected_text: editedText,
            });
            onUpdate(updatedSegment);
            setIsEditing(false);
        } catch (error) {
            console.error('Failed to update segment:', error);
            alert('Failed to save changes. Please try again.');
        } finally {
            setIsSaving(false);
        }
    };

    const handleCancel = () => {
        setEditedText(segment.corrected_text || segment.original_text);
        setIsEditing(false);
    };

    const handleDelete = async () => {
        setIsDeleting(true);
        try {
            await deleteTranscriptSegment(segment.id);
            onDelete();
        } catch (error) {
            console.error('Failed to delete segment:', error);
            alert('Failed to delete segment. Please try again.');
            setIsDeleting(false);
        }
    };

    const displayText = segment.corrected_text || segment.original_text;
    const hasCorrection = segment.corrected_text !== null;

    const handleClick = () => {
        onClick();
        // Remove focus from the clicked element to prevent spacebar from scrolling
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
    };

    return (
        <div
            ref={itemRef}
            className="group relative flex gap-3 py-1.5"
        >
            {/* Timestamp */}
            <button
                onClick={handleClick}
                onMouseDown={(e) => e.preventDefault()}
                className={`shrink-0 w-12 text-left text-sm ${isActive
                    ? 'font-medium text-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-400 hover:text-zinc-600 dark:text-zinc-500 dark:hover:text-zinc-300'
                    }`}
            >
                {formatMs(segment.start_ms)}
            </button>

            {/* Text content */}
            {isEditing ? (
                <div className="flex-1 space-y-2">
                    <Textarea
                        ref={textareaRef}
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        aria-label="Transcript text"
                        rows={3}
                    />
                    <div className="flex gap-2">
                        <Button size="sm" onClick={handleSave} disabled={isSaving}>
                            {isSaving ? 'Saving...' : 'Save'}
                        </Button>
                        <Button variant="outline" size="sm" onClick={handleCancel} disabled={isSaving}>
                            Cancel
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="flex-1 flex items-start gap-2">
                    <p
                        className={`flex-1 cursor-pointer text-sm leading-relaxed ${isActive
                            ? 'font-medium text-zinc-900 dark:text-zinc-50'
                            : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                        onClick={handleClick}
                        onMouseDown={(e) => e.preventDefault()}
                    >
                        {displayText}
                    </p>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                        {hasCorrection && (
                            <span className="text-[10px] text-green-600 dark:text-green-500">✓</span>
                        )}
                        <SimpleTooltip label="Edit transcript">
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => setIsEditing(true)}
                                aria-label="Edit transcript"
                                className="text-muted-foreground"
                            >
                                <PencilIcon />
                            </Button>
                        </SimpleTooltip>
                        <AlertDialog>
                            <SimpleTooltip label="Delete segment">
                                <AlertDialogTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        disabled={isDeleting}
                                        aria-label="Delete segment"
                                        className="text-muted-foreground hover:text-red-500 dark:hover:text-red-400"
                                    >
                                        {isDeleting ? <Loader2Icon className="animate-spin" /> : <Trash2Icon />}
                                    </Button>
                                </AlertDialogTrigger>
                            </SimpleTooltip>
                            <AlertDialogContent size="sm">
                                <AlertDialogHeader>
                                    <AlertDialogTitle>Delete this segment?</AlertDialogTitle>
                                    <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                                    <AlertDialogAction variant="destructive" onClick={handleDelete}>
                                        Delete
                                    </AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function TranscriptDisplay({
    segments,
    currentTime,
    onSegmentClick,
    onSegmentUpdate,
    onSegmentDelete,
    actions,
}: TranscriptDisplayProps) {
    const currentTimeMs = currentTime * 1000;

    // Find the active segment based on current time
    const activeSegmentId = segments.find(
        (segment) =>
            currentTimeMs >= segment.start_ms && currentTimeMs <= segment.end_ms
    )?.id;

    const header = (
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200 pr-2 pl-4 dark:border-zinc-800">
            <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-50">
                Transcript
            </h2>
            {actions}
        </div>
    );

    if (segments.length === 0) {
        return (
            <div className="rounded border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
                {header}
                <p className="p-8 text-center text-sm text-zinc-400 dark:text-zinc-500">
                    No transcript available.
                </p>
            </div>
        );
    }

    return (
        <div className="flex h-[calc(100vh-12rem)] flex-col rounded border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
            {header}

            {/* Segments list */}
            <div className="flex-1 overflow-y-auto px-4 py-3">
                <div className="space-y-0.5">
                    {segments.map((segment) => (
                        <TranscriptSegmentItem
                            key={segment.id}
                            segment={segment}
                            isActive={segment.id === activeSegmentId}
                            onClick={() => onSegmentClick(segment.start_ms)}
                            onUpdate={onSegmentUpdate}
                            onDelete={() => onSegmentDelete(segment.id)}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
}
