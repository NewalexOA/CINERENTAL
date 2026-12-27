import { useMemo, useState, type ReactNode } from 'react';
import { isSameMinute, isValid, parseISO } from 'date-fns';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { cn } from '../../../lib/utils';

export interface InlinePeriodPickerProps {
  /** Accessible name of the period trigger. */
  label: string;
  start: string | null;
  end: string | null;
  /** Trigger content: the displayed period text. */
  children: ReactNode;
  onSave: (start: string | null, end: string | null) => Promise<void>;
  /** Returns a user-facing error message, or null when the period is valid. */
  validate: (start: string | null, end: string | null) => string | null;
  /** Shows an explicit action that saves a cleared period (both null). */
  allowClear?: boolean;
  disabled?: boolean;
  /** Tooltip shown on the trigger, e.g. why editing is disabled. */
  title?: string;
  triggerClassName?: string;
  testId?: string;
  savingTestId?: string;
}

function samePeriod(
  startA: string | null,
  endA: string | null,
  startB: string | null,
  endB: string | null,
): boolean {
  if (!startA || !endA || !startB || !endB) {
    return (startA ?? null) === (startB ?? null) && (endA ?? null) === (endB ?? null);
  }
  const fromA = parseISO(startA);
  const toA = parseISO(endA);
  const fromB = parseISO(startB);
  const toB = parseISO(endB);
  if (
    !isValid(fromA) ||
    !isValid(toA) ||
    !isValid(fromB) ||
    !isValid(toB)
  ) {
    return false;
  }
  return isSameMinute(fromA, fromB) && isSameMinute(toA, toB);
}

function parseRangeDate(value: string | null) {
  if (!value) return undefined;
  const parsed = parseISO(value);
  return isValid(parsed) ? parsed : undefined;
}

/**
 * Click-to-edit period: the trigger shows the current period and opens the
 * shared DateTimeRangePicker. A complete valid pair is saved immediately;
 * invalid pairs are reported with a toast and the picker is restored.
 */
export function InlinePeriodPicker({
  label,
  start,
  end,
  children,
  onSave,
  validate,
  allowClear = false,
  disabled = false,
  title,
  triggerClassName,
  testId,
  savingTestId,
}: InlinePeriodPickerProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);

  const pickerDate = useMemo(
    () => ({ from: parseRangeDate(start), to: parseRangeDate(end) }),
    [start, end],
  );

  const resetPicker = () => setPickerKey((key) => key + 1);

  const handleChange = async (range: { from?: Date; to?: Date } | undefined) => {
    if (disabled || saving) return;
    const nextStart = range?.from ? range.from.toISOString() : null;
    const nextEnd = range?.to ? range.to.toISOString() : null;

    if (!nextStart && !nextEnd) {
      if (allowClear) {
        // Clearing the input text is a transient edit; the explicit button
        // below saves an empty period.
        resetPicker();
        return;
      }
      const message = validate(nextStart, nextEnd);
      if (message) toast.error(message);
      resetPicker();
      return;
    }

    if (!nextStart || !nextEnd) {
      const message = validate(nextStart, nextEnd);
      if (message) toast.error(message);
      resetPicker();
      return;
    }

    const error = validate(nextStart, nextEnd);
    if (error) {
      toast.error(error);
      resetPicker();
      return;
    }

    if (samePeriod(nextStart, nextEnd, start, end)) {
      // A blur caused by opening the calendar must not close the popover.
      return;
    }

    setSaving(true);
    try {
      await onSave(nextStart, nextEnd);
      setOpen(false);
    } catch {
      resetPicker();
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (disabled || saving) return;
    if (!start && !end) {
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(null, null);
      setOpen(false);
    } catch {
      resetPicker();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled && next) return;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          disabled={disabled}
          title={disabled ? title : undefined}
          data-testid={testId}
          className={cn(
            'inline-flex max-w-full cursor-pointer items-baseline gap-x-1 whitespace-nowrap rounded-sm text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            triggerClassName,
          )}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="space-y-2 p-3">
          <DateTimeRangePicker
            key={pickerKey}
            date={pickerDate}
            setDate={(range) => void handleChange(range)}
            disabled={disabled || saving}
          />
          {saving && (
            <span
              role="status"
              data-testid={savingTestId}
              className="inline-flex items-center gap-1 text-[0.6875rem] text-muted-foreground"
            >
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              Сохранение…
            </span>
          )}
          {allowClear && (start || end) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={disabled || saving}
              onClick={() => void handleClear()}
            >
              Очистить период
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
