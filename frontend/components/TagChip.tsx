'use client';

import { XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { tagChipStyle, tagColor } from '@/lib/tag-colors';

interface TagChipProps {
    name: string;
    color?: string;
    count?: number;
    active?: boolean;
    size?: 'sm' | 'md';
    onClick?: () => void;
    onRemove?: () => void;
    disabled?: boolean;
    /** Render as a plain outline chip, without the tag's color. */
    plain?: boolean;
}

export default function TagChip({ name, color, count, active, size = 'md', onClick, onRemove, disabled, plain }: TagChipProps) {
    const className = cn(
        'max-w-full',
        size === 'sm' && 'h-4.5 px-1.5 text-[11px]',
        onClick && !active && 'hover:brightness-95 dark:hover:brightness-125',
        onRemove && 'pr-1',
    );

    // Selected filter chips keep the primary style; the dot still shows the tag's color.
    const style = active || plain ? undefined : tagChipStyle(color);

    const label = (
        <>
            {!plain && (
                <span
                    aria-hidden
                    className={cn('shrink-0 rounded-full', size === 'sm' ? 'size-1.5' : 'size-2')}
                    style={{ backgroundColor: tagColor(color).hex }}
                />
            )}
            <span className="truncate">{name}</span>
            {count !== undefined && (
                <span className={active ? 'opacity-70' : 'text-muted-foreground'}>{count}</span>
            )}
        </>
    );

    if (onClick && !onRemove) {
        return (
            <Badge asChild variant={active ? 'default' : 'outline'} className={className} style={style}>
                <button type="button" onClick={onClick} disabled={disabled} aria-pressed={active}>
                    {label}
                </button>
            </Badge>
        );
    }

    return (
        <Badge variant={active ? 'default' : 'outline'} className={className} style={style}>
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
