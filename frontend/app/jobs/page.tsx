'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { getScanJobs, getScanStatus, retryScanErrors, deleteScanJob, getRagJobs, triggerRagIndex, getRetranscribeJobs } from '@/lib/api';
import type { ScanJob, ScanSummary, RagJobStatus, RetranscribeJobStatus } from '@/lib/types';
import { Loader2Icon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/simple-tooltip';

type Filter = 'all' | 'active' | 'error';
type JobType = 'scan' | 'rag' | 'transcribe';

function statusBadge(status: string) {
    const base = 'inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium';
    switch (status) {
        case 'pending':
            return <span className={`${base} bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400`}>pending</span>;
        case 'processing':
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

function formatTime(iso: string | null): string {
    if (!iso) return '—';
    const utc = /[Z+]|-\d{2}:\d{2}$/.test(iso) ? iso : iso + 'Z';
    return new Date(utc).toLocaleString(undefined, {
        month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
    });
}

function formatDuration(startedAt: string | null, finishedAt: string | null): string {
    if (!startedAt || !finishedAt) return '—';
    const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
    if (ms < 1000) return `${ms}ms`;
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function basename(path: string): string {
    return path.split('/').pop() ?? path;
}

const RAG_ACTIVE_STATUSES = new Set(['pending', 'chunking', 'embedding']);
const TRANSCRIBE_ACTIVE_STATUSES = new Set(['pending', 'processing']);

export default function JobsPage() {
    const [jobType, setJobType] = useState<JobType>('scan');

    // Scan state
    const [jobs, setJobs] = useState<ScanJob[]>([]);
    const [summary, setSummary] = useState<ScanSummary | null>(null);
    const [filter, setFilter] = useState<Filter>('active');
    const [loading, setLoading] = useState(true);
    const [retryState, setRetryState] = useState<'idle' | 'loading' | 'done'>('idle');
    const [deletingIds, setDeletingIds] = useState<Set<number>>(new Set());

    // RAG state
    const [ragJobs, setRagJobs] = useState<RagJobStatus[]>([]);
    const [ragFilter, setRagFilter] = useState<Filter>('active');
    const [ragLoading, setRagLoading] = useState(true);
    const [ragRetryState, setRagRetryState] = useState<'idle' | 'loading' | 'done'>('idle');

    // Re-transcribe state
    const [transcribeJobs, setTranscribeJobs] = useState<RetranscribeJobStatus[]>([]);
    const [transcribeFilter, setTranscribeFilter] = useState<Filter>('all');
    const [transcribeLoading, setTranscribeLoading] = useState(true);

    const loadScan = useCallback(async () => {
        setLoading(true);
        try {
            const statusParam = filter === 'active' ? 'processing' : filter === 'error' ? 'error' : undefined;
            const [jobsData, summaryData] = await Promise.all([
                getScanJobs({ status: statusParam, limit: 50 }),
                getScanStatus(),
            ]);
            setJobs(jobsData);
            setSummary(summaryData);
        } finally {
            setLoading(false);
        }
    }, [filter]);

    const loadRag = useCallback(async () => {
        setRagLoading(true);
        try {
            const statusParam = ragFilter === 'error' ? 'error' : undefined;
            const data = await getRagJobs({ status: statusParam });
            setRagJobs(data);
        } finally {
            setRagLoading(false);
        }
    }, [ragFilter]);

    const loadTranscribe = useCallback(async () => {
        setTranscribeLoading(true);
        try {
            const statusParam = transcribeFilter === 'error' ? 'error' : undefined;
            setTranscribeJobs(await getRetranscribeJobs({ status: statusParam }));
        } finally {
            setTranscribeLoading(false);
        }
    }, [transcribeFilter]);

    useEffect(() => { if (jobType === 'scan') loadScan(); }, [loadScan, jobType]);
    useEffect(() => { if (jobType === 'rag') loadRag(); }, [loadRag, jobType]);
    useEffect(() => { if (jobType === 'transcribe') loadTranscribe(); }, [loadTranscribe, jobType]);

    const reloadCurrent = jobType === 'scan' ? loadScan : jobType === 'rag' ? loadRag : loadTranscribe;
    const currentLoading = jobType === 'scan' ? loading : jobType === 'rag' ? ragLoading : transcribeLoading;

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

    const handleRagRetry = async () => {
        setRagRetryState('loading');
        try {
            await triggerRagIndex();
            setRagRetryState('done');
            await loadRag();
        } finally {
            setTimeout(() => setRagRetryState('idle'), 2000);
        }
    };

    const visibleTranscribeJobs = transcribeFilter === 'active'
        ? transcribeJobs.filter(j => TRANSCRIBE_ACTIVE_STATUSES.has(j.status))
        : transcribeJobs;

    const visibleRagJobs = ragFilter === 'active'
        ? ragJobs.filter(j => RAG_ACTIVE_STATUSES.has(j.status))
        : ragJobs;

    const ragSummary = {
        pending: ragJobs.filter(j => j.status === 'pending').length,
        inProgress: ragJobs.filter(j => j.status === 'chunking' || j.status === 'embedding').length,
        done: ragJobs.filter(j => j.status === 'done').length,
        error: ragJobs.filter(j => j.status === 'error').length,
    };

    const hasRagErrors = ragSummary.error > 0;
    const hasScanErrors = summary && summary.error > 0;

    return (
        <div className="flex flex-1 flex-col">
            {/* Header */}
            <div className="sticky top-0 z-10 flex h-14 shrink-0 items-center justify-between border-b border-zinc-200 px-6 dark:border-zinc-800 dark:bg-zinc-950">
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
                    {jobType === 'rag' && hasRagErrors && (
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={handleRagRetry}
                            disabled={ragRetryState === 'loading'}
                        >
                            {ragRetryState === 'loading' ? (
                                <Loader2Icon className="animate-spin" />
                            ) : (
                                <RefreshCwIcon />
                            )}
                            {ragRetryState === 'done' ? 'Requeued' : 'Retry errors'}
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={reloadCurrent}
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
                    {(['scan', 'rag', 'transcribe'] as JobType[]).map((t) => (
                        <Button
                            key={t}
                            variant={jobType === t ? 'default' : 'ghost'}
                            size="sm"
                            onClick={() => setJobType(t)}
                            aria-pressed={jobType === t}
                            className={`text-xs uppercase tracking-wide ${jobType === t ? '' : 'text-muted-foreground'}`}
                        >
                            {t === 'scan' ? 'Scan' : t === 'rag' ? 'RAG Index' : 'Re-transcribe'}
                        </Button>
                    ))}
                </div>

                {jobType === 'scan' ? (
                    <>
                        {/* Scan summary cards */}
                        {summary && (
                            <div className="grid grid-cols-5 gap-3">
                                {[
                                    { label: 'Pending', value: summary.pending, color: 'text-zinc-600 dark:text-zinc-400' },
                                    { label: 'Processing', value: summary.processing, color: 'text-blue-600 dark:text-blue-400' },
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
                                <svg className="h-5 w-5 animate-spin text-zinc-400" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                </svg>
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
                                            <th className="px-4 py-2.5 text-left text-xs font-medium text-zinc-500 dark:text-zinc-400">Duration</th>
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
                                                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{formatDuration(job.started_at, job.finished_at)}</td>
                                                    <td className="px-4 py-3">
                                                        <SimpleTooltip label="Delete job">
                                                            <Button
                                                                variant="ghost"
                                                                size="icon-xs"
                                                                onClick={() => handleDelete(job.id)}
                                                                disabled={job.status === 'processing' || deletingIds.has(job.id)}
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
                                                        <td colSpan={5} className="px-4 py-2">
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
                                <svg className="h-5 w-5 animate-spin text-zinc-400" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                </svg>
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
                        {/* RAG summary cards */}
                        <div className="grid grid-cols-4 gap-3">
                            {[
                                { label: 'Pending', value: ragSummary.pending, color: 'text-zinc-600 dark:text-zinc-400' },
                                { label: 'In Progress', value: ragSummary.inProgress, color: 'text-blue-600 dark:text-blue-400' },
                                { label: 'Done', value: ragSummary.done, color: 'text-green-600 dark:text-green-400' },
                                { label: 'Errors', value: ragSummary.error, color: 'text-red-600 dark:text-red-400' },
                            ].map(({ label, value, color }) => (
                                <div key={label} className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{label}</p>
                                    <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</p>
                                </div>
                            ))}
                        </div>

                        {/* RAG filter strip */}
                        <div className="flex gap-1">
                            {(['active', 'all', 'error'] as Filter[]).map((f) => (
                                <Button
                                    key={f}
                                    variant={ragFilter === f ? 'secondary' : 'ghost'}
                                    size="sm"
                                    onClick={() => setRagFilter(f)}
                                    aria-pressed={ragFilter === f}
                                    className={`text-xs capitalize ${ragFilter === f ? '' : 'text-muted-foreground'}`}
                                >
                                    {f}
                                </Button>
                            ))}
                        </div>

                        {/* RAG job table */}
                        {ragLoading ? (
                            <div className="flex flex-1 items-center justify-center">
                                <svg className="h-5 w-5 animate-spin text-zinc-400" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                                </svg>
                            </div>
                        ) : visibleRagJobs.length === 0 ? (
                            <div className="flex flex-1 items-center justify-center">
                                <p className="text-sm text-zinc-400 dark:text-zinc-500">
                                    {ragFilter === 'all'
                                        ? 'No RAG index jobs yet — trigger indexing from Settings.'
                                        : `No ${ragFilter} RAG jobs.`}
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
                                        {visibleRagJobs.map((job) => (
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
