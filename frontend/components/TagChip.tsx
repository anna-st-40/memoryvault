'use client';

import { XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface TagChipProps {
    name: string;
    count?: number;
    active?: boolean;
    size?: 'sm' | 'md';
    onClick?: () => void;
    onRemove?: () => void;
    disabled?: boolean;
}

export default function TagChip({ name, count, active, size = 'md', onClick, onRemove, disabled }: TagChipProps) {
    const className = cn(
        'max-w-full',
        size === 'sm' && 'h-4.5 px-1.5 text-[11px]',
        onClick && !active && 'hover:bg-muted',
        onRemove && 'pr-1',
    );

    const label = (
        <>
            <span className="truncate">{name}</span>
            {count !== undefined && (
                <span className={active ? 'opacity-70' : 'text-muted-foreground'}>{count}</span>
            )}
        </>
    );

    if (onClick && !onRemove) {
        return (
            <Badge asChild variant={active ? 'default' : 'outline'} className={className}>
                <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active}>
                    {label}
                </button>
            </Badge>
        );
    }

    return (
        <Badge variant={active ? 'default' : 'outline'} className={className}>
            {label}
            {onRemove && (
                <button
                    type="button"
                    onClick={onRemove}
                    disabled={disabled}
                    aria-label={`Remove tag "${name}"`}
                    className="rounded-full text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                    <XIcon className="size-3" />
                </button>
            )}
        </Badge>
    );
}
