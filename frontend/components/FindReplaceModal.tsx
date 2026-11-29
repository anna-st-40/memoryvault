'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Loader2Icon } from 'lucide-react';
import { findInTranscripts, replaceInTranscripts } from '@/lib/api';
import { formatMs } from '@/lib/time';
import type { FindOptions, TranscriptFindResult, TranscriptMatch } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface FindReplaceModalProps {
    open: boolean;
    onClose: () => void;
}

const SEARCH_DEBOUNCE_MS = 300;
/** Characters of surrounding text shown on each side of a match. */
const CONTEXT_CHARS = 60;

type Piece = { kind: 'text' | 'match' | 'gap'; value: string };

/** Split a segment into plain text and matches, cutting long stretches between matches down to some context. */
function toPieces(text: string, spans: [number, number][]): Piece[] {
    const pieces: Piece[] = [];
    let pos = 0;
    spans.forEach(([start, end], i) => {
        const before = text.slice(pos, start);
        if (i === 0) {
            if (before.length > CONTEXT_CHARS) pieces.push({ kind: 'gap', value: '…' });
            pieces.push({ kind: 'text', value: before.length > CONTEXT_CHARS ? before.slice(-CONTEXT_CHARS) : before });
        } else if (before.length > CONTEXT_CHARS * 2) {
            pieces.push({ kind: 'text', value: before.slice(0, CONTEXT_CHARS) });
            pieces.push({ kind: 'gap', value: ' … ' });
            pieces.push({ kind: 'text', value: before.slice(-CONTEXT_CHARS) });
        } else {
            pieces.push({ kind: 'text', value: before });
        }
        pieces.push({ kind: 'match', value: text.slice(start, end) });
        pos = end;
    });
    const after = text.slice(pos);
    pieces.push({ kind: 'text', value: after.length > CONTEXT_CHARS ? after.slice(0, CONTEXT_CHARS) : after });
    if (after.length > CONTEXT_CHARS) pieces.push({ kind: 'gap', value: '…' });
    // Segments start with a space; don't indent the first line.
    if (pieces[0]?.kind === 'text') pieces[0] = { ...pieces[0], value: pieces[0].value.trimStart() };
    return pieces;
}

function Checkbox({
    checked,
    indeterminate = false,
    onChange,
    label,
}: {
    checked: boolean;
    indeterminate?: boolean;
    onChange: (checked: boolean) => void;
    label: string;
}) {
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (ref.current) ref.current.indeterminate = indeterminate;
    }, [indeterminate]);
    return (
        <input
            ref={ref}
            type="checkbox"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
            aria-label={label}
            className="size-4 shrink-0 cursor-pointer accent-blue-600"
        />
    );
}

function MatchText({ match, replace }: { match: TranscriptMatch; replace: string }) {
    const pieces = useMemo(() => toPieces(match.text, match.spans), [match]);
    return (
        <p className="min-w-0 flex-1 text-sm leading-relaxed">
            {pieces.map((piece, i) =>
                piece.kind === 'match' ? (
                    <span key={i}>
                        <mark className="rounded-sm bg-red-100 px-0.5 text-red-800 line-through decoration-red-400 dark:bg-red-950 dark:text-red-200">
                            {piece.value}
                        </mark>
                        {replace && (
                            <mark className="ml-0.5 rounded-sm bg-green-100 px-0.5 text-green-800 dark:bg-green-950 dark:text-green-200">
                                {replace}
                            </mark>
                        )}
                    </span>
                ) : (
                    <span key={i} className={piece.kind === 'gap' ? 'text-muted-foreground' : undefined}>
                        {piece.value}
                    </span>
                ),
            )}
        </p>
    );
}

export default function FindReplaceModal({ open, onClose }: FindReplaceModalProps) {
    const [find, setFind] = useState('');
    const [replace, setReplace] = useState('');
    const [options, setOptions] = useState<FindOptions>({ match_case: false, whole_word: true });
    const [result, setResult] = useState<TranscriptFindResult | null>(null);
    const [searching, setSearching] = useState(false);
    const [replacing, setReplacing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    // An empty replacement deletes the matched text, so it asks for a second click.
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    // Everything in the results is selected unless unticked.
    const [deselected, setDeselected] = useState<Set<number>>(new Set());
    // Bumped on every search so a slow, older response can't overwrite a newer one.
    const searchId = useRef(0);

    async function runSearch(text: string, opts: FindOptions) {
        const id = ++searchId.current;
        if (!text.trim()) {
            setResult(null);
            setSearching(false);
            return;
        }
        setSearching(true);
        try {
            const res = await findInTranscripts(text, opts);
            if (id !== searchId.current) return;
            setResult(res);
            setDeselected(new Set());
            setConfirmingDelete(false);
            setError(null);
        } catch (err) {
            if (id !== searchId.current) return;
            console.error('Find failed:', err);
            setError('Search failed. Check the backend logs.');
        } finally {
            if (id === searchId.current) setSearching(false);
        }
    }

    useEffect(() => {
        if (!open) return;
        const timer = setTimeout(() => runSearch(find, options), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [open, find, options]);

    const groups = useMemo(() => {
        const byVideo = new Map<number, { title: string; matches: TranscriptMatch[] }>();
        for (const m of result?.matches ?? []) {
            const group = byVideo.get(m.video_id) ?? { title: m.video_title, matches: [] };
            group.matches.push(m);
            byVideo.set(m.video_id, group);
        }
        return [...byVideo.entries()].map(([videoId, g]) => ({ videoId, ...g }));
    }, [result]);

    const shown = result?.matches ?? [];
    const selectedIds = shown.filter((m) => !deselected.has(m.segment_id)).map((m) => m.segment_id);

    function setSelected(ids: number[], selected: boolean) {
        setDeselected((prev) => {
            const next = new Set(prev);
            for (const id of ids) {
                if (selected) next.delete(id);
                else next.add(id);
            }
            return next;
        });
    }

    function close() {
        searchId.current++;
        setFind('');
        setReplace('');
        setResult(null);
        setError(null);
        setNotice(null);
        setDeselected(new Set());
        setConfirmingDelete(false);
        onClose();
    }

    async function handleReplace() {
        if (selectedIds.length === 0 || replacing) return;
        setConfirmingDelete(false);
        setReplacing(true);
        setError(null);
        setNotice(null);
        try {
            const res = await replaceInTranscripts(find, replace, options, selectedIds);
            const segs = `${res.segments_changed} segment${res.segments_changed === 1 ? '' : 's'}`;
            const vids = `${res.videos_changed} video${res.videos_changed === 1 ? '' : 's'}`;
            setNotice(`${replace ? 'Replaced' : 'Deleted'} in ${segs} across ${vids}.`);
            await runSearch(find, options);
        } catch (err) {
            console.error('Replace failed:', err);
            setError('Replace failed. Check the backend logs.');
        } finally {
            setReplacing(false);
        }
    }

    const videoCount = groups.length;
    const capped = result !== null && result.total_segments > shown.length;

    return (
        <Dialog open={open} onOpenChange={(o) => !o && close()}>
            {/* Anchored near the top so the inputs stay put as the result list grows and shrinks. */}
            <DialogContent className="top-[7vh] flex max-h-[85vh] translate-y-0 flex-col sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Find and replace in transcripts</DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-2">
                    <div className="relative">
                        <Input
                            autoFocus
                            type="text"
                            value={find}
                            onChange={(e) => {
                                setFind(e.target.value);
                                setNotice(null);
                            }}
                            placeholder="Find (e.g. Catherine)"
                            maxLength={200}
                            aria-label="Find"
                            className="h-9 pr-8"
                        />
                        {searching && (
                            <Loader2Icon className="absolute right-2.5 top-2.5 size-4 animate-spin text-muted-foreground" />
                        )}
                    </div>
                    <Input
                        type="text"
                        value={replace}
                        onChange={(e) => {
                            setReplace(e.target.value);
                            setConfirmingDelete(false);
                        }}
                        placeholder="Replace with (e.g. Kathryn)"
                        aria-label="Replace with"
                        className="h-9"
                    />
                    <div className="flex items-center gap-4 text-sm">
                        <label className="flex cursor-pointer items-center gap-1.5">
                            <Checkbox
                                checked={options.whole_word}
                                onChange={(whole_word) => setOptions((o) => ({ ...o, whole_word }))}
                                label="Whole word"
                            />
                            Whole word
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                            <Checkbox
                                checked={options.match_case}
                                onChange={(match_case) => setOptions((o) => ({ ...o, match_case }))}
                                label="Match case"
                            />
                            Match case
                        </label>
                    </div>
                    {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
                    {notice && <p className="text-xs text-green-700 dark:text-green-400">{notice}</p>}
                </div>

                {result && (
                    <div className="flex items-center gap-2 border-b pb-2 text-xs text-muted-foreground">
                        {shown.length > 0 && (
                            <Checkbox
                                checked={selectedIds.length === shown.length}
                                indeterminate={selectedIds.length > 0 && selectedIds.length < shown.length}
                                onChange={(checked) => setSelected(shown.map((m) => m.segment_id), checked)}
                                label="Select all matches"
                            />
                        )}
                        <span>
                            {result.total_occurrences === 0
                                ? 'No matches.'
                                : `${result.total_occurrences} match${result.total_occurrences === 1 ? '' : 'es'} in ${result.total_segments} segment${result.total_segments === 1 ? '' : 's'}${capped ? '' : ` across ${videoCount} video${videoCount === 1 ? '' : 's'}`}`}
                            {capped && ` · showing the first ${shown.length} segments`}
                        </span>
                    </div>
                )}

                <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
                    {groups.map((group) => {
                        const ids = group.matches.map((m) => m.segment_id);
                        const selectedInGroup = ids.filter((id) => !deselected.has(id)).length;
                        return (
                            <section key={group.videoId} className="mb-3">
                                <label className="sticky top-0 z-10 flex cursor-pointer items-center gap-2 bg-background py-1.5 text-sm font-medium">
                                    <Checkbox
                                        checked={selectedInGroup === ids.length}
                                        indeterminate={selectedInGroup > 0 && selectedInGroup < ids.length}
                                        onChange={(checked) => setSelected(ids, checked)}
                                        label={`Select all matches in ${group.title}`}
                                    />
                                    <span className="truncate">{group.title}</span>
                                </label>
                                <ul className="divide-y rounded-lg border">
                                    {group.matches.map((m) => (
                                        <li key={m.segment_id} className="flex items-start gap-2 px-2 py-2">
                                            <span className="pt-0.5">
                                                <Checkbox
                                                    checked={!deselected.has(m.segment_id)}
                                                    onChange={(checked) => setSelected([m.segment_id], checked)}
                                                    label={`Include match at ${formatMs(m.start_ms)}`}
                                                />
                                            </span>
                                            <Link
                                                href={`/videos/${m.video_id}?t=${m.start_ms}`}
                                                target="_blank"
                                                className="w-12 shrink-0 pt-0.5 text-xs tabular-nums text-blue-600 hover:underline dark:text-blue-400"
                                                title="Open the video at this point in a new tab"
                                            >
                                                {formatMs(m.start_ms)}
                                            </Link>
                                            <MatchText match={m} replace={replace} />
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        );
                    })}
                </div>

                <div className="flex items-center justify-between gap-3 border-t pt-3">
                    <p className="text-xs text-muted-foreground">
                        Saved like hand edits. The original transcription is still stored.
                    </p>
                    {confirmingDelete ? (
                        <span className="flex shrink-0 items-center gap-2">
                            <span className="text-sm">
                                Delete the matched text in {selectedIds.length} segment{selectedIds.length === 1 ? '' : 's'}?
                            </span>
                            <Button variant="destructive" onClick={handleReplace} disabled={replacing}>
                                {replacing ? 'Deleting…' : 'Delete'}
                            </Button>
                            <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={replacing}>
                                Cancel
                            </Button>
                        </span>
                    ) : (
                        <Button
                            onClick={replace ? handleReplace : () => setConfirmingDelete(true)}
                            disabled={replacing || selectedIds.length === 0}
                            variant={replace ? 'default' : 'outline'}
                            className={replace ? 'shrink-0 bg-blue-600 text-white hover:bg-blue-700' : 'shrink-0'}
                        >
                            {replacing
                                ? 'Replacing…'
                                : `${replace ? 'Replace' : 'Delete'} in ${selectedIds.length} segment${selectedIds.length === 1 ? '' : 's'}`}
                        </Button>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
