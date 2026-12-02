import type { Metadata } from 'next';
import SemanticMemoryMapClient from '@/components/map/SemanticMemoryMapClient';
import MapLayoutBanner from '@/components/map/MapLayoutBanner';
import { getSemanticMapPoints, getSemanticMapStatusServer } from '@/lib/semantic-map';

export const metadata: Metadata = {
    title: 'Semantic Memory Map | MemoryVault',
    description: 'Interactive semantic map of your personal archive videos.',
};

export const dynamic = 'force-dynamic';

export default async function SemanticMemoryMapPage() {
    // The banner is optional: if the status call fails, still show the map.
    const [points, status] = await Promise.all([
        getSemanticMapPoints(),
        getSemanticMapStatusServer().catch(() => null),
    ]);

    return (
        <main className="flex flex-1 flex-col px-4 py-8 sm:px-6 lg:px-8">
            <header className="mb-6">
                <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                    Semantic Memory Map
                </h1>
                <p className="mt-2 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
                    Each dot is a video from your archive. Nearby points are contextually related.
                </p>
            </header>

            {status && status.pending_videos > 0 && (
                // Remount on new server data so the banner starts from fresh counts.
                <MapLayoutBanner
                    key={`${status.mapped_videos}:${status.pending_videos}`}
                    initialStatus={status}
                />
            )}
            <SemanticMemoryMapClient points={points} />
        </main>
    );
}
