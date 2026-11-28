'use client';

import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { TAG_COLORS, tagColor, tint, type TagColorKey } from '@/lib/tag-colors';

interface TagColorPickerProps {
    value: string;
    onChange: (color: TagColorKey) => void;
    /** Accessible name for the trigger, e.g. `Color for "vlog"`. */
    label: string;
    size?: 'sm' | 'md';
    disabled?: boolean;
}

/** A color swatch that opens a palette of tag colors. */
export default function TagColorPicker({ value, onChange, label, size = 'md', disabled }: TagColorPickerProps) {
    const [open, setOpen] = useState(false);
    const current = tagColor(value);

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    disabled={disabled}
                    aria-label={`${label}: ${current.label}`}
                    className={cn(
                        'flex shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-transparent outline-none transition-colors hover:border-ring focus-visible:border-ring data-[state=open]:border-ring disabled:cursor-not-allowed disabled:opacity-50',
                        size === 'sm' ? 'size-6' : 'size-9',
                    )}
                >
                    <span
                        className={cn('rounded-full', size === 'sm' ? 'size-3.5' : 'size-5')}
                        style={{ backgroundColor: current.hex }}
                    />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-3">
                <div role="radiogroup" aria-label={label} className="grid grid-cols-6 gap-2">
                    {TAG_COLORS.map((color) => {
                        const selected = color.key === current.key;
                        return (
                            <button
                                key={color.key}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                aria-label={color.label}
                                onClick={() => {
                                    onChange(color.key);
                                    setOpen(false);
                                }}
                                className={cn(
                                    'flex size-7 cursor-pointer items-center justify-center rounded-full outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring',
                                    selected && 'ring-2 ring-foreground',
                                )}
                                style={{ backgroundColor: tint(color.hex, 25) }}
                            >
                                <span className="size-5 rounded-full" style={{ backgroundColor: color.hex }} />
                            </button>
                        );
                    })}
                </div>
            </PopoverContent>
        </Popover>
    );
}
