import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';

import { cn } from '../../lib/utils';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './tooltip';

interface HintProps {
  /** Accessible name of the trigger: screen readers read it instead of the icon. */
  label: string;
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
}

/**
 * A small ⓘ whose explanation appears on hover or keyboard focus.
 *
 * Radix closes a tooltip on the trigger click, so a tap on a touch screen would
 * never open it. A capture-phase click listener stops that handler and toggles
 * the tooltip itself; a document pointerdown closes it on an outside tap. The
 * text also lives in an `sr-only` node linked with `aria-describedby`, so screen
 * readers get it without opening the tooltip.
 */
export function Hint({ label, children, side = 'top', align = 'center', className }: HintProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();

  useEffect(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const handleClick = (event: MouseEvent) => {
      event.stopPropagation();
      setOpen((current) => !current);
    };
    trigger.addEventListener('click', handleClick, true);
    return () => trigger.removeEventListener('click', handleClick, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!triggerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={label}
            aria-describedby={descriptionId}
            className={cn(
              '-m-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              className,
            )}
          >
            <Info className="h-3 w-3" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} align={align}>
          {children}
        </TooltipContent>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        {children}
      </span>
    </TooltipProvider>
  );
}
