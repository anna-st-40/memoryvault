'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2Icon } from 'lucide-react';
import { triggerMapLayout, getSemanticMapStatus } from '@/lib/api';
import type { SemanticMapStatus } from '@/lib/types';
import { Button } from '@/components/ui/button';

const POLL_MS = 3000;

function videoCount(n: number): string {
    return `${n} video${n === 1 ? '' : 's'}`;
}

/**
 * Shown above the map while some embedded videos haven't been placed on it yet.
 * The worker queues a layout run when embeddings finish, so this mostly just
 * waits; it refreshes the page whenever new points have been placed.
 */
export default function MapLayoutBanner({ initialStatus }: { initialStatus: SemanticMapStatus }) {
    const router = useRouter();
    const [status, setStatus] = useState(initialStatus);
    const [error, setError] = useState<string | null>(null);
    const [triggering, setTriggering] = useState(false);

    const pending = status.pending_videos;

    useEffect(() => {
        if (pending === 0) return;
        let cancelled = false;
        const timer = setInterval(async () => {
            try {
                const next = await getSemanticMapStatus();
                if (cancelled) return;
                setStatus(next);
                if (next.mapped_videos !== initialStatus.mapped_videos || next.pending_videos === 0) {
                    router.refresh();
                }
            } catch {
                // Keep showing the last known status; the next poll may succeed.
            }
        }, POLL_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [pending, initialStatus.mapped_videos, router]);

    if (pending === 0) return null;

    async function handleUpdate() {
        setTriggering(true);
        setError(null);
        try {
            await triggerMapLayout('incremental');
            setStatus((s) => ({ ...s, layout_in_progress: true, last_layout_error: null }));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not start the map update.');
        } finally {
            setTriggering(false);
        }
    }

    if (status.layout_in_progress) {
        return (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                <Loader2Icon className="size-4 shrink-0 animate-spin" />
                <span>
                    Adding {videoCount(pending)} to the map. It will refresh when they&apos;re placed.
                </span>
            </div>
        );
    }

    const failure = error ?? status.last_layout_error;

    return (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
            <div className="min-w-0 flex-1">
                <p>{videoCount(pending)} {pending === 1 ? 'isn’t' : 'aren’t'} on the map yet.</p>
                {failure && (
                    <p className="mt-1 text-red-700 dark:text-red-400">Last map update failed: {failure}</p>
                )}
            </div>
            <Button
                variant="outline"
                size="sm"
                onClick={handleUpdate}
                disabled={triggering}
                className="border-amber-400 bg-transparent text-amber-900 hover:bg-amber-100 hover:text-amber-950 dark:border-amber-600 dark:bg-transparent dark:text-amber-100 dark:hover:bg-amber-900/40 dark:hover:text-amber-50"
            >
                {triggering ? 'Starting…' : 'Add them now'}
            </Button>
        </div>
    );
}
