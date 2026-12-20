'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { CalendarDaysIcon, ChevronRightIcon, ClipboardCheckIcon, LayoutGridIcon, Loader2Icon, MapIcon, RefreshCwIcon, ReplaceIcon, SettingsIcon, SparkleIcon, TableIcon } from 'lucide-react';
import { triggerScan, triggerMapLayout, triggerEmbeddingIndex } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SimpleTooltip } from '@/components/simple-tooltip';
import FindReplaceModal from '@/components/FindReplaceModal';

type ScanState = 'idle' | 'loading' | 'success' | 'error';

const NAV_ICON = "size-4.5 shrink-0";

interface NavItemProps {
    href: string;
    active: boolean;
    collapsed: boolean;
    label: string;
    icon: React.ReactNode;
}

function NavItem({ href, active, collapsed, label, icon }: NavItemProps) {
    const link = (
        <Link
            href={href}
            aria-label={collapsed ? label : undefined}
            aria-current={active ? 'page' : undefined}
            className={`flex items-center gap-2.5 rounded px-2 py-2 text-sm transition-colors ${active
                ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50'
                : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50'
                } ${collapsed ? 'justify-center' : ''}`}
        >
            {icon}
            {!collapsed && <span className="truncate">{label}</span>}
        </Link>
    );
    return collapsed ? <SimpleTooltip label={label} side="right">{link}</SimpleTooltip> : link;
}

function SettingsTooltip({ enabled, children }: { enabled: boolean; children: React.ReactElement }) {
    return enabled ? <SimpleTooltip label="Settings" side="right">{children}</SimpleTooltip> : children;
}

export default function Sidebar() {
    const [collapsed, setCollapsed] = useState(true);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [findReplaceOpen, setFindReplaceOpen] = useState(false);
    const [scanState, setScanState] = useState<ScanState>('idle');
    const [scanMessage, setScanMessage] = useState('');
    const [layoutState, setLayoutState] = useState<ScanState>('idle');
    const [layoutMessage, setLayoutMessage] = useState('');
    const [embeddingIndexState, setEmbeddingIndexState] = useState<ScanState>('idle');
    const [embeddingIndexMessage, setEmbeddingIndexMessage] = useState('');
    const pathname = usePathname();
    const handleMapLayout = async () => {
        setLayoutState('loading');
        setLayoutMessage('');
        try {
            await triggerMapLayout('full');
            setLayoutState('success');
            setLayoutMessage('Map rebuild started in the background.');
        } catch {
            setLayoutState('error');
            setLayoutMessage('Map rebuild failed. Check the backend logs.');
        } finally {
            setTimeout(() => {
                setLayoutState('idle');
                setLayoutMessage('');
                setSettingsOpen(false);
            }, 3000);
        }
    };

    const handleEmbeddingIndex = async () => {
        setEmbeddingIndexState('loading');
        setEmbeddingIndexMessage('');
        try {
            const result = await triggerEmbeddingIndex();
            setEmbeddingIndexState('success');
            setEmbeddingIndexMessage(
                result.enqueued === 0
                    ? 'All memories already re-embedded.'
                    : `Re-embedding ${result.enqueued} video${result.enqueued === 1 ? '' : 's'}…`
            );
        } catch {
            setEmbeddingIndexState('error');
            setEmbeddingIndexMessage('Re-embedding failed. Check the backend logs.');
        } finally {
            setTimeout(() => {
                setEmbeddingIndexState('idle');
                setEmbeddingIndexMessage('');
                setSettingsOpen(false);
            }, 3000);
        }
    };

    const handleRescan = async () => {
        setScanState('loading');
        setScanMessage('');
        try {
            const result = await triggerScan();
            setScanState('success');
            setScanMessage(
                result.enqueued === 0
                    ? 'No new videos found.'
                    : `${result.enqueued} video${result.enqueued === 1 ? '' : 's'} queued for processing.`
            );
        } catch {
            setScanState('error');
            setScanMessage('Scan failed. Check the backend logs.');
        } finally {
            setTimeout(() => {
                setScanState('idle');
                setScanMessage('');
                setSettingsOpen(false);
            }, 3000);
        }
    };


    return (
        <>
            <aside
                className={`relative flex h-screen shrink-0 flex-col overflow-hidden border-r border-zinc-200 bg-white transition-[width] duration-200 ease-in-out dark:border-zinc-800 dark:bg-zinc-950 ${collapsed ? 'w-14' : 'w-48'
                    }`}
            >
                {/* Logo + toggle */}
                <div className={`flex h-14 shrink-0 items-center border-b border-zinc-200 dark:border-zinc-800 ${collapsed ? 'justify-center' : 'justify-between px-3'}`}>
                    {!collapsed && (
                        <span className="truncate text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                            MemoryVault
                        </span>
                    )}
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => {
                            setCollapsed((c) => !c);
                            if (!collapsed) setSettingsOpen(false);
                        }}
                        className="text-muted-foreground"
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        <ChevronRightIcon className={`transition-transform duration-200 ${collapsed ? '' : 'rotate-180'}`} />
                    </Button>
                </div>

                {/* Nav */}
                <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
                    <NavItem href="/" active={pathname === '/'} collapsed={collapsed} label="Grid" icon={<LayoutGridIcon className={NAV_ICON} />} />
                    <NavItem href="/map" active={pathname.startsWith('/map')} collapsed={collapsed} label="Map" icon={<MapIcon className={NAV_ICON} />} />
                    <NavItem href="/calendar" active={pathname.startsWith('/calendar')} collapsed={collapsed} label="Calendar" icon={<CalendarDaysIcon className={NAV_ICON} />} />
                    {/* <NavItem href="/search" active={pathname.startsWith('/search')} collapsed={collapsed} label="Search" icon={<SearchIcon />} /> */}
                    <NavItem href="/ask" active={pathname.startsWith('/ask')} collapsed={collapsed} label="Ask" icon={<SparkleIcon className={NAV_ICON} />} />
                    <div className="flex-1" />
                    <NavItem href="/jobs" active={pathname.startsWith('/jobs')} collapsed={collapsed} label="Jobs" icon={<ClipboardCheckIcon className={NAV_ICON} />} />
                </nav>

                {/* Settings trigger */}
                <div className="shrink-0 border-t border-zinc-200 p-2 dark:border-zinc-800">
                    <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
                        <SettingsTooltip enabled={collapsed}>
                            <PopoverTrigger asChild>
                                <button
                                    aria-label={collapsed ? 'Settings' : undefined}
                                    className={`flex w-full items-center gap-2.5 rounded px-2 py-2 text-sm transition-colors ${settingsOpen
                                        ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50'
                                        : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50'
                                        } ${collapsed ? 'justify-center' : ''}`}
                                >
                                    <SettingsIcon className={NAV_ICON} />
                                    {!collapsed && <span className="truncate">Settings</span>}
                                </button>
                            </PopoverTrigger>
                        </SettingsTooltip>
                        <PopoverContent side="right" align="end" sideOffset={8} className="w-56 gap-0 p-1">
                            <Button
                                variant="ghost"
                                onClick={handleRescan}
                                disabled={scanState === 'loading'}
                                className="h-9 w-full justify-start px-3 font-normal"
                            >
                                {scanState === 'loading' ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                                {scanState === 'loading' ? 'Checking...' : 'Check for new videos'}
                            </Button>
                            {scanMessage && (
                                <p className={`px-3 pb-2 text-xs ${scanState === 'error' ? 'text-red-500' : 'text-muted-foreground'}`}>
                                    {scanMessage}
                                </p>
                            )}
                            <Button
                                variant="ghost"
                                onClick={handleMapLayout}
                                disabled={layoutState === 'loading'}
                                className="h-9 w-full justify-start px-3 font-normal"
                            >
                                {layoutState === 'loading' ? <Loader2Icon className="animate-spin" /> : <TableIcon />}
                                {layoutState === 'loading' ? 'Rebuilding...' : 'Rebuild semantic map'}
                            </Button>
                            {layoutMessage && (
                                <p className={`px-3 pb-2 text-xs ${layoutState === 'error' ? 'text-red-500' : 'text-muted-foreground'}`}>
                                    {layoutMessage}
                                </p>
                            )}
                            <Button
                                variant="ghost"
                                onClick={handleEmbeddingIndex}
                                disabled={embeddingIndexState === 'loading'}
                                className="h-9 w-full justify-start px-3 font-normal"
                            >
                                {embeddingIndexState === 'loading' ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                                {embeddingIndexState === 'loading' ? 'Re-embedding memories…' : 'Re-embed memories'}
                            </Button>
                            {embeddingIndexMessage && (
                                <p className={`px-3 pb-2 text-xs ${embeddingIndexState === 'error' ? 'text-red-500' : 'text-muted-foreground'}`}>
                                    {embeddingIndexMessage}
                                </p>
                            )}
                            <Button
                                variant="ghost"
                                onClick={() => {
                                    setSettingsOpen(false);
                                    setFindReplaceOpen(true);
                                }}
                                className="h-9 w-full justify-start px-3 font-normal"
                            >
                                <ReplaceIcon />
                                Find and replace
                            </Button>
                        </PopoverContent>
                    </Popover>
                </div>
            </aside>
            <FindReplaceModal open={findReplaceOpen} onClose={() => setFindReplaceOpen(false)} />
        </>
    );
}
