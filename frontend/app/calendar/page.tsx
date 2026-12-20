import type { Metadata } from 'next';
import CalendarView from '@/components/calendar/CalendarView';

export const metadata: Metadata = {
    title: 'Calendar | MemoryVault',
    description: 'When your videos were recorded, day by day.',
};

export default function CalendarPage() {
    return <CalendarView />;
}
