'use client';

import { useCallback, useSyncExternalStore } from 'react';

/** Display options for the video grid, remembered in localStorage. */
export interface GridViewPrefs {
    showTags: boolean;
    showTagColors: boolean;
    showDateRail: boolean;
}

const STORAGE_KEY = 'memoryvault.gridView';
const DEFAULTS: GridViewPrefs = { showTags: true, showTagColors: true, showDateRail: true };

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cached: GridViewPrefs = DEFAULTS;

function read(): GridViewPrefs {
    const raw = localStorage.getItem(STORAGE_KEY);
    // Return the same object while storage is unchanged, as useSyncExternalStore requires.
    if (raw !== cachedRaw) {
        cachedRaw = raw;
        try {
            cached = { ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) };
        } catch {
            cached = DEFAULTS;
        }
    }
    return cached;
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    // Keep other open tabs in sync.
    const onStorage = (e: StorageEvent) => {
        if (e.key === STORAGE_KEY) listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

export function useGridViewPrefs() {
    const prefs = useSyncExternalStore(subscribe, read, () => DEFAULTS);

    const update = useCallback((patch: Partial<GridViewPrefs>) => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...read(), ...patch }));
        listeners.forEach((l) => l());
    }, []);

    return [prefs, update] as const;
}
