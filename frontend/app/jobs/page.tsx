'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { getScanJobs, getScanStatus, retryScanErrors, deleteScanJob, getEmbeddingJobs, triggerEmbeddingIndex, getRetranscribeJobs } from '@/lib/api';
import type { ScanJob, ScanSummary, EmbeddingJobStatus, RetranscribeJobStatus } from '@/lib/types';
import { Loader2Icon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/simple-tooltip';

type Filter = 'all' | 'active' | 'error';
type JobType = 'scan' | 'embedding' | 'transcribe';

function statusBadge(status: string) {
    const base = 'inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium';
    switch (status) {
        case 'pending':
            return <span className={`${base} bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400`}>pending</span>;
        case 'queued':
            return <span className={`${base} bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300`}>queued</span>;
        case 'processing':
        case 'ingesting':
        case 'transcribing':
        case 'chunking':
            return <span className={`${base} bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300`}>{status}</span>;
        case 'embedding':
            return <span className={`${base} bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300`}>embedding</span>;
        case 'done':
            return <span className={`${base} bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300`}>done</span>;
        case 'duplicate':
            return <span className={`${base} bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300`}>duplicate</span>;
        case 'error':
            return <span className={`${base} bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300`}>error</span>;
        default:
            return <span className={`${base} bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400`}>{status}</span>;
    }
}

/** Parse a backend timestamp; SQLite drops the offset, and the stored times are UTC. */
function parseUtc(iso: string): number {
    return new Date(/[Z+]|-\d{2}:\d{2}$/.test(iso) ? iso : iso + 'Z').getTime();
}

function formatTime(iso: string | null): string {
    if (!iso) return '—';
    return new Date(parseUtc(iso)).toLocaleString(undefined, {
        month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
    });
}

function formatMs(ms: number): string {
    ms = Math.max(0, ms);
    if (ms < 1000) return `${ms}ms`;
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function formatDuration(startedAt: string | null, finishedAt: string | null): string {
    if (!startedAt || !finishedAt) return '—';
    const ms = parseUtc(finishedAt) - parseUtc(startedAt);
    if (ms < 1000) return `${ms}ms`;
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Where a stage ends: a timestamp, still running (measured up to `now`), or unknown. */
type StageEnd = string | 'running' | null;

interface Stage {
    key: string;
    label: string;
    hint: string;
    start: (job: ScanJob) => string | null;
    end: (job: ScanJob) => StageEnd;
}

// Jobs that ended during ingest (duplicates, ingest errors) have no ingested_at;
// their ingest stage ends at finished_at.
const SCAN_STAGES: Stage[] = [
    {
        key: 'ingest',
        label: 'Ingest',
        hint: 'Copy check, hash, remux/move, thumbnail',
        start: (j) => j.started_at,
        end: (j) =>
            j.ingested_at ??
            (j.status === 'ingesting'
                ? 'running'
                : (j.status === 'duplicate' || j.status === 'error') && !j.transcribe_started_at
                  ? j.finished_at
                  : null),
    },
    {
        key: 'wait',
        label: 'Queued',
        hint: 'Waiting for the transcriber',
        start: (j) => j.ingested_at,
        end: (j) => j.transcribe_started_at ?? (j.status === 'queued' ? 'running' : null),
    },
    {
        key: 'transcribe',
        label: 'Transcribe',
        hint: 'WhisperX transcription',
        start: (j) => j.transcribe_started_at,
        end: (j) => j.finished_at ?? (j.status === 'transcribing' ? 'running' : null),
    },
    {
        key: 'total',
        label: 'Total',
        hint: 'Start of ingest to finish',
        start: (j) => j.started_at,
        end: (j) => j.finished_at ?? (SCAN_RUNNING_OR_QUEUED.has(j.status) ? 'running' : null),
    },
];

const SCAN_RUNNING_OR_QUEUED = new Set(['ingesting', 'queued', 'transcribing']);

function StageTime({ job, stage, now }: { job: ScanJob; stage: Stage; now: number }) {
    const start = stage.start(job);
    const end = stage.end(job);
    if (!start || !end) return <span className="text-zinc-300 dark:text-zinc-600">—</span>;
    if (end === 'running') {
        return (
            <span className="text-blue-600 dark:text-blue-400" title="In progress (as of last refresh)">
                {formatMs(now - parseUtc(start))}…
            </span>
        );
    }
    return <span className="tabular-nums">{formatMs(parseUtc(end) - parseUtc(start))}</span>;
}

function basename(path: string): string {
    return path.split('/').pop() ?? path;
}

const SCAN_ACTIVE_STATUSES = 'pending,ingesting,queued,transcribing';
const SCAN_RUNNING_STATUSES = new Set(['ingesting', 'transcribing']);
const EMBEDDING_ACTIVE_STATUSES = new Set(['pending', 'chunking', 'embedding']);
const TRANSCRIBE_ACTIVE_STATUSES = new Set(['pending', 'processing']);

// Background refresh intervals: fast while something is in flight, slow otherwise.
const POLL_ACTIVE_MS = 3000;
const POLL_IDLE_MS = 20000;

// silent: refresh in place without swapping the table for the loading spinner.
type LoadOptions = { silent?: boolean };

export default function JobsPage() {
    const [jobType, setJobType] = useState<JobType>('scan');

    // Scan state
    const [jobs, setJobs] = useState<ScanJob[]>([]);
    const [summary, setSummary] = useState<ScanSummary | null>(null);
    const [filter, setFilter] = useState<Filter>('active');
    const [loading, setLoading] = useState(true);
    const [retryState, setRetryState] = useState<'idle' | 'loading' | 'done'>('idle');
    const [deletingIds, setDeletingIds] = useState<Set<number>>(new Set());
    const [loadedAt, setLoadedAt] = useState(0);

    // Embedding state
    const [embeddingJobs, setEmbeddingJobs] = useState<EmbeddingJobStatus[]>([]);
    const [embeddingFilter, setEmbeddingFilter] = useState<Filter>('active');
    const [embeddingLoading, setEmbeddingLoading] = useState(true);
    const [embeddingRetryState, setEmbeddingRetryState] = useState<'idle' | 'loading' | 'done'>('idle');

    // Re-transcribe state
    const [transcribeJobs, setTranscribeJobs] = useState<RetranscribeJobStatus[]>([]);
    const [transcribeFilter, setTranscribeFilter] = useState<Filter>('all');
    const [transcribeLoading, setTranscribeLoading] = useState(true);

    // Each load bumps its counter; a response that is no longer the latest
    // (e.g. a poll that started before the filter changed) is discarded.
    const scanSeq = useRef(0);
    const embeddingSeq = useRef(0);
    const transcribeSeq = useRef(0);

    const loadScan = useCallback(async ({ silent = false }: LoadOptions = {}) => {
        const seq = ++scanSeq.current;
        if (!silent) setLoading(true);
        try {
            const statusParam = filter === 'active' ? SCAN_ACTIVE_STATUSES : filter === 'error' ? 'error' : undefined;
            const [jobsData, summaryData] = await Promise.all([
                getScanJobs({ status: statusParam, limit: 50 }),
                getScanStatus(),
            ]);
            if (seq !== scanSeq.current) return;
            setJobs(jobsData);
            setSummary(summaryData);
            setLoadedAt(Date.now());
        } finally {
            if (seq === scanSeq.current) setLoading(false);
        }
    }, [filter]);

    const loadEmbedding = useCallback(async ({ silent = false }: LoadOptions = {}) => {
        const seq = ++embeddingSeq.current;
        if (!silent) setEmbeddingLoading(true);
        try {
            const statusParam = embeddingFilter === 'error' ? 'error' : undefined;
            const data = await getEmbeddingJobs({ status: statusParam });
            if (seq !== embeddingSeq.current) return;
            setEmbeddingJobs(data);
        } finally {
            if (seq === embeddingSeq.current) setEmbeddingLoading(false);
        }
    }, [embeddingFilter]);

    const loadTranscribe = useCallback(async ({ silent = false }: LoadOptions = {}) => {
        const seq = ++transcribeSeq.current;
        if (!silent) setTranscribeLoading(true);
        try {
            const statusParam = transcribeFilter === 'error' ? 'error' : undefined;
            const data = await getRetranscribeJobs({ status: statusParam });
            if (seq !== transcribeSeq.current) return;
            setTranscribeJobs(data);
        } finally {
            if (seq === transcribeSeq.current) setTranscribeLoading(false);
        }
    }, [transcribeFilter]);

    useEffect(() => { if (jobType === 'scan') loadScan(); }, [loadScan, jobType]);
    useEffect(() => { if (jobType === 'embedding') loadEmbedding(); }, [loadEmbedding, jobType]);
    useEffect(() => { if (jobType === 'transcribe') loadTranscribe(); }, [loadTranscribe, jobType]);

    const reloadCurrent = jobType === 'scan' ? loadScan : jobType === 'embedding' ? loadEmbedding : loadTranscribe;
    const currentLoading = jobType === 'scan' ? loading : jobType === 'embedding' ? embeddingLoading : transcribeLoading;

    const hasActiveJobs = jobType === 'scan'
        ? (summary?.active ?? 0) > 0
        : jobType === 'embedding'
            ? embeddingJobs.some(j => EMBEDDING_ACTIVE_STATUSES.has(j.status))
            : transcribeJobs.some(j => TRANSCRIBE_ACTIVE_STATUSES.has(j.status));

    // Poll the visible tab in the background. Each tick schedules the next one
    // only after its request settles, so slow responses never stack up.
    // Polling stops while the browser tab is hidden and resumes immediately on return.
    useEffect(() => {
        const interval = hasActiveJobs ? POLL_ACTIVE_MS : POLL_IDLE_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;
        let inFlight = false;

        const schedule = () => {
            clearTimeout(timer);
            if (!stopped && document.visibilityState === 'visible') {
                timer = setTimeout(tick, interval);
            }
        };

        const tick = async () => {
            if (inFlight) return;
            inFlight = true;
            try {
                await reloadCurrent({ silent: true });
            } catch {
                // Transient failure; keep showing the last good data and try again next tick.
            } finally {
                inFlight = false;
                schedule();
            }
        };

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                clearTimeout(timer);
                tick();
            } else {
                clearTimeout(timer);
            }
        };

        schedule();
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            stopped = true;
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [reloadCurrent, hasActiveJobs]);

    const handleDelete = async (jobId: number) => {
        setDeletingIds(prev => new Set(prev).add(jobId));
        try {
            await deleteScanJob(jobId);
            setJobs(prev => prev.filter(j => j.id !== jobId));
            setSummary(prev => prev ? { ...prev, total: prev.total - 1 } : prev);
        } finally {
            setDeletingIds(prev => { const s = new Set(prev); s.delete(jobId); return s; });
        }
    };

    const handleRetry = async () => {
        setRetryState('loading');
        try {
            await retryScanErrors();
            setRetryState('done');
            await loadScan();
        } finally {
            setTimeout(() => setRetryState('idle'), 2000);
        }
    };

    const handleEmbeddingRetry = async () => {
        setEmbeddingRetryState('loading');
        try {
            await triggerEmbeddingIndex();
            setEmbeddingRetryState('done');
            await loadEmbedding();
        } finally {
            setTimeout(() => setEmbeddingRetryState('idle'), 2000);
        }
    };

    const visibleTranscribeJobs = transcribeFilter === 'active'
        ? transcribeJobs.filter(j => TRANSCRIBE_ACTIVE_STATUSES.has(j.status))
        : transcribeJobs;

    const visibleEmbeddingJobs = embeddingFilter === 'active'
        ? embeddingJobs.filter(j => EMBEDDING_ACTIVE_STATUSES.has(j.status))
        : embeddingJobs;

    const embeddingSummary = {
        pending: embeddingJobs.filter(j => j.status === 'pending').length,
        inProgress: embeddingJobs.filter(j => j.status === 'chunking' || j.status === 'embedding').length,
        done: embeddingJobs.filter(j => j.status === 'done').length,
        error: embeddingJobs.filter(j => j.status === 'error').length,
    };

    const hasEmbeddingErrors = embeddingSummary.error > 0;
    const hasScanErrors = summary && summary.error > 0;

    return (
        <div className="flex flex-1 flex-col">
            {/* Header */}
            <div className="sticky top-0 z-10 flex h-14 shrink-0 items-center justify-between border-b border-zinc-200 bg-background px-6 dark:border-zinc-800">
                <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Background Jobs</h1>
                <div className="flex items-center gap-2">
                    {jobType === 'scan' && hasScanErrors && (
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={handleRetry}
                            disabled={retryState === 'loading'}
                        >
                            {retryState === 'loading' ? (
                                <Loader2Icon className="animate-spin" />
                            ) : (
                                <RefreshCwIcon />
                            )}
                            {retryState === 'done' ? 'Requeued' : 'Retry errors'}
                        </Button>
                    )}
                    {jobType === 'embedding' && hasEmbeddingErrors && (
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={handleEmbeddingRetry}
                            disabled={embeddingRetryState === 'loading'}
                        >
                            {embeddingRetryState === 'loading' ? (
                                <Loader2Icon className="animate-spin" />
                            ) : (
                                <RefreshCwIcon />
                            )}
                            {embeddingRetryState === 'done' ? 'Requeued' : 'Retry errors'}
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => reloadCurrent()}
                        disabled={currentLoading}
                        className="text-muted-foreground"
                    >
                        <RefreshCwIcon className={currentLoading ? 'animate-spin' : undefined} />
                        Refresh
                    </Button>
                </div>
            </div>

            <div className="flex flex-col gap-4 p-6">
                {/* Job type selector */}
                <div className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800 pb-3">
                    {(['scan', 'embedding', 'transcribe'] as JobType[]).map((t) => (
                        <Button
                            key={t}
                            variant={jobType === t ? 'default' : 'ghost'}
                            size="sm"
                            onClick={() => setJobType(t)}
                            aria-pressed={jobType === t}
                            className={`text-xs uppercase tracking-wide ${jobType === t ? '' : 'text-muted-foreground'}`}
                        >
                            {t === 'scan' ? 'Scan' : t === 'embedding' ? 'Embed' : 'Re-transcribe'}
                        </Button>
                    ))}
                </div>

                {jobType === 'scan' ? (
                    <>
                        {/* Scan summary cards */}
                        {summary && (
                            <div className="grid grid-cols-4 gap-3 lg:grid-cols-7">
                                {[
                                    { label: 'Pending', value: summary.pending, color: 'text-zinc-600 dark:text-zinc-400' },
                                    { label: 'Ingesting', value: summary.ingesting, color: 'text-blue-600 dark:text-blue-400' },
                                    { label: 'Queued', value: summary.queued, color: 'text-sky-600 dark:text-sky-400' },
                                    { label: 'Transcribing', value: summary.transcribing, color: 'text-blue-600 dark:text-blue-400' },
                                    { label: 'Done', value: summary.done, color: 'text-green-600 dark:text-green-400' },
                                    { label: 'Duplicates', value: summary.duplicate, color: 'text-amber-600 dark:text-amber-400' },
                                    { label: 'Errors', value: summary.error, color: 'text-red-600 dark:text-red-400' },
                                ].map(({ label, value, color }) => (
                                    <div key={label} className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                                        <p className="text-xs text-zinc-500 dark:text-zinc-400">{label}</p>
                                        <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</p>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Scan filter strip */}
                        <div className="flex gap-1">
                            {(['active', 'all', 'error'] as Filter[]).map((f) => (
                                <Button
                                    key={f}
                                    variant={filter === f ? 'secondary' : 'ghost'}
                                    size="sm"
                                    onClick={() => setFilter(f)}
                                    aria-pressed={filter === f}
                                    className={`text-xs capitalize ${filter === f ? '' : 'text-muted-foreground'}`}
                                >
                                    {f}
                                </Button>
                            ))}
                        </div>

                        {/* Scan job table */}
                        {loading ? (
                            <div className="flex flex-1 items-center justify-center">
                                <Loader2Icon className="h-5 w-5 animate-spin text-zinc-400" />
                            </div>
                        ) : jobs.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center">
                                <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                    {filter === 'all'
                                        ? 'No scan jobs yet — trigger a scan from Settings.'
                                        : `No ${filter} jobs.`}
                                </p>
                            </div>
                        ) : (
                            <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">File</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Status</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Enqueued</th>
                                            {SCAN_STAGES.map((stage) => (
                                                <th key={stage.key} className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">
                                                    <SimpleTooltip label={stage.hint}>
                                                        <span className="cursor-default">{stage.label}</span>
                                                    </SimpleTooltip>
                                                </th>
                                            ))}
                                            <th className="px-4 py-2.5" />
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                                        {jobs.map((job) => (
                                            <Fragment key={job.id}>
                                                <tr className="bg-white dark:bg-zinc-950">
                                                    <td className="max-w-xs px-4 py-3">
                                                        <span className="block truncate font-medium text-zinc-900 dark:text-zinc-50" title={job.source_path}>
                                                            {basename(job.source_path)}
                                                        </span>
                                                    </td>
                                                    <td className="px-4 py-3">{statusBadge(job.status)}</td>
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatTime(job.enqueued_at)}</td>
                                                    {SCAN_STAGES.map((stage) => (
                                                        <td key={stage.key} className="whitespace-nowrap px-4 py-3 text-zinc-500 dark:text-zinc-400">
                                                            <StageTime job={job} stage={stage} now={loadedAt} />
                                                        </td>
                                                    ))}
                                                    <td className="px-4 py-3">
                                                        <SimpleTooltip label="Delete job">
                                                            <Button
                                                                variant="ghost"
                                                                size="icon-xs"
                                                                onClick={() => handleDelete(job.id)}
                                                                disabled={SCAN_RUNNING_STATUSES.has(job.status) || deletingIds.has(job.id)}
                                                                aria-label="Delete job"
                                                                className="text-muted-foreground hover:text-red-500 disabled:opacity-30 dark:hover:text-red-400"
                                                            >
                                                                <Trash2Icon />
                                                            </Button>
                                                        </SimpleTooltip>
                                                    </td>
                                                </tr>
                                                {job.status === 'error' && job.error_message && (
                                                    <tr className="bg-red-50 dark:bg-red-950/20">
                                                        <td colSpan={4 + SCAN_STAGES.length} className="px-4 py-2">
                                                            <p className="text-xs text-red-600 dark:text-red-400">{job.error_message}</p>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                ) : jobType === 'transcribe' ? (
                    <>
                        {/* Re-transcribe filter strip */}
                        <div className="flex gap-1">
                            {(['active', 'all', 'error'] as Filter[]).map((f) => (
                                <Button
                                    key={f}
                                    variant={transcribeFilter === f ? 'secondary' : 'ghost'}
                                    size="sm"
                                    onClick={() => setTranscribeFilter(f)}
                                    aria-pressed={transcribeFilter === f}
                                    className={`text-xs capitalize ${transcribeFilter === f ? '' : 'text-muted-foreground'}`}
                                >
                                    {f}
                                </Button>
                            ))}
                        </div>

                        {/* Re-transcribe job table */}
                        {transcribeLoading ? (
                            <div className="flex flex-1 items-center justify-center">
                                <Loader2Icon className="h-5 w-5 animate-spin text-zinc-400" />
                            </div>
                        ) : visibleTranscribeJobs.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center">
                                <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                    {transcribeFilter === 'all'
                                        ? 'No re-transcriptions yet — start one from a video’s settings menu.'
                                        : `No ${transcribeFilter} re-transcribe jobs.`}
                                </p>
                            </div>
                        ) : (
                            <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Video</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Status</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Enqueued</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Duration</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                                        {visibleTranscribeJobs.map((job) => (
                                            <Fragment key={job.id}>
                                                <tr className="bg-white dark:bg-zinc-950">
                                                    <td className="max-w-xs px-4 py-3">
                                                        <span className="block truncate font-medium text-zinc-900 dark:text-zinc-50">
                                                            {job.video_title ?? job.video_filename ?? `Video #${job.video_id}`}
                                                        </span>
                                                    </td>
                                                    <td className="px-4 py-3">{statusBadge(job.status)}</td>
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatTime(job.enqueued_at)}</td>
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatDuration(job.started_at, job.finished_at)}</td>
                                                </tr>
                                                {job.status === 'error' && job.error_message && (
                                                    <tr className="bg-red-50 dark:bg-red-950/20">
                                                        <td colSpan={4} className="px-4 py-2">
                                                            <p className="text-xs text-red-600 dark:text-red-400">{job.error_message}</p>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                ) : (
                    <>
                        {/* Embedding summary cards */}
                        <div className="grid grid-cols-4 gap-3">
                            {[
                                { label: 'Pending', value: embeddingSummary.pending, color: 'text-zinc-600 dark:text-zinc-400' },
                                { label: 'In Progress', value: embeddingSummary.inProgress, color: 'text-blue-600 dark:text-blue-400' },
                                { label: 'Done', value: embeddingSummary.done, color: 'text-green-600 dark:text-green-400' },
                                { label: 'Errors', value: embeddingSummary.error, color: 'text-red-600 dark:text-red-400' },
                            ].map(({ label, value, color }) => (
                                <div key={label} className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{label}</p>
                                    <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</p>
                                </div>
                            ))}
                        </div>

                        {/* Embedding filter strip */}
                        <div className="flex gap-1">
                            {(['active', 'all', 'error'] as Filter[]).map((f) => (
                                <Button
                                    key={f}
                                    variant={embeddingFilter === f ? 'secondary' : 'ghost'}
                                    size="sm"
                                    onClick={() => setEmbeddingFilter(f)}
                                    aria-pressed={embeddingFilter === f}
                                    className={`text-xs capitalize ${embeddingFilter === f ? '' : 'text-muted-foreground'}`}
                                >
                                    {f}
                                </Button>
                            ))}
                        </div>

                        {/* Embedding job table */}
                        {embeddingLoading ? (
                            <div className="flex flex-1 items-center justify-center">
                                <Loader2Icon className="h-5 w-5 animate-spin text-zinc-400" />
                            </div>
                        ) : visibleEmbeddingJobs.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center">
                                <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                    {embeddingFilter === 'all'
                                        ? 'No embedding jobs yet — re-embed memories from Settings.'
                                        : `No ${embeddingFilter} embedding jobs.`}
                                </p>
                            </div>
                        ) : (
                            <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Video</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Status</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Created</th>
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Duration</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                                        {visibleEmbeddingJobs.map((job) => (
                                            <Fragment key={job.id}>
                                                <tr className="bg-white dark:bg-zinc-950">
                                                    <td className="max-w-xs px-4 py-3">
                                                        <span className="block truncate font-medium text-zinc-900 dark:text-zinc-50">
                                                            {job.video_title ?? job.video_filename ?? `Video #${job.video_id}`}
                                                        </span>
                                                    </td>
                                                    <td className="px-4 py-3">{statusBadge(job.status)}</td>
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatTime(job.created_at)}</td>
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatDuration(job.created_at, job.embedded_at)}</td>
                                                </tr>
                                                {job.status === 'error' && job.error_message && (
                                                    <tr className="bg-red-50 dark:bg-red-950/20">
                                                        <td colSpan={4} className="px-4 py-2">
                                                            <p className="text-xs text-red-600 dark:text-red-400">{job.error_message}</p>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
