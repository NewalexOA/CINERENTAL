import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

import { Input } from '../../../components/ui/input';
import { Textarea } from '../../../components/ui/textarea';
import { cn } from '../../../lib/utils';

export interface InlineEditableTextProps {
  value: string;
  onSave: (next: string) => Promise<void>;
  /** Accessible name of the edit control. */
  label: string;
  placeholder?: string;
  /** Text shown when the value is empty; the save handler receives an empty string. */
  emptyText?: string;
  multiline?: boolean;
  required?: boolean;
  requiredMessage?: string;
  onInvalid?: (message: string) => void;
  disabled?: boolean;
  className?: string;
  displayClassName?: string;
  inputClassName?: string;
  testId?: string;
  savingTestId?: string;
  /** Unsaved draft restored from an external store when editing starts. */
  initialDraft?: string;
  /** Called with the current draft while editing; null clears the stored draft. */
  onDraftChange?: (draft: string | null) => void;
}

/**
 * Click-to-edit text field. Clicking the displayed value switches to an input
 * (or textarea); blur commits a changed non-empty value, Enter commits a
 * single-line value, Escape cancels. A failed save restores the old value.
 */
export function InlineEditableText({
  value,
  onSave,
  label,
  placeholder,
  emptyText,
  multiline = false,
  required = false,
  requiredMessage,
  onInvalid,
  disabled = false,
  className,
  displayClassName,
  inputClassName,
  testId,
  savingTestId,
  initialDraft,
  onDraftChange,
}: InlineEditableTextProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(initialDraft ?? value);
  }, [value, editing, initialDraft]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const startEditing = () => {
    if (disabled || saving) return;
    cancelRef.current = false;
    setDraft(initialDraft ?? value);
    setEditing(true);
  };

  const cancel = () => {
    cancelRef.current = true;
    setDraft(value);
    onDraftChange?.(null);
    setEditing(false);
  };

  const commit = async () => {
    if (!editing || saving) return;
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    const next = multiline ? draft : draft.trim();
    if (required && !next.trim()) {
      onInvalid?.(requiredMessage ?? 'Значение не может быть пустым');
      setDraft(value);
      onDraftChange?.(null);
      setEditing(false);
      return;
    }
    if (next === value) {
      setDraft(value);
      onDraftChange?.(null);
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(next);
      onDraftChange?.(null);
      setEditing(false);
    } catch {
      setDraft(value);
      onDraftChange?.(null);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key === 'Enter' && !multiline && !event.shiftKey) {
      event.preventDefault();
      void commit();
    }
  };

  if (editing) {
    return (
      <span className={cn('inline-flex max-w-full items-center gap-1', className)}>
        {multiline ? (
          <Textarea
            ref={(node) => {
              inputRef.current = node;
            }}
            aria-label={label}
            value={draft}
            placeholder={placeholder}
            disabled={saving}
            onChange={(event) => {
              setDraft(event.target.value);
              onDraftChange?.(event.target.value);
            }}
            onBlur={() => void commit()}
            onKeyDown={handleKeyDown}
            className={inputClassName}
          />
        ) : (
          <Input
            ref={(node) => {
              inputRef.current = node;
            }}
            aria-label={label}
            value={draft}
            placeholder={placeholder}
            disabled={saving}
            onChange={(event) => {
              setDraft(event.target.value);
              onDraftChange?.(event.target.value);
            }}
            onBlur={() => void commit()}
            onKeyDown={handleKeyDown}
            className={inputClassName}
          />
        )}
        {saving && (
          <Loader2
            role="status"
            aria-label="Сохранение…"
            data-testid={savingTestId}
            className="h-3 w-3 shrink-0 animate-spin text-muted-foreground"
          />
        )}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={startEditing}
      disabled={disabled}
      data-testid={testId}
      title={`Изменить: ${label}`}
      className={cn(
        'max-w-full cursor-text rounded-sm text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        displayClassName,
      )}
    >
      {value ? value : (emptyText ?? '—')}
    </button>
  );
}
