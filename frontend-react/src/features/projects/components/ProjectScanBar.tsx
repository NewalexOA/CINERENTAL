import { ChangeEvent, KeyboardEvent, RefObject } from 'react';
import { Barcode, X } from 'lucide-react';

import { Hint } from '../../../components/ui/hint';
import { Input } from '../../../components/ui/input';

interface ProjectScanBarProps {
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
  /** Enter handling for pages that branch scan vs manual search themselves. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Enter handling for pages where any submitted code is a scan. */
  onSubmit?: () => void;
  placeholder: string;
  ariaLabel: string;
  /** Explains what scanning and typing do; shown on hover, not as page text. */
  hint: string;
  hintId: string;
  inputRef?: RefObject<HTMLInputElement>;
  autoFocus?: boolean;
  disabled?: boolean;
  testId?: string;
  /** Keeps page-specific test hooks for the shared clear button. */
  clearTestId?: string;
}

/**
 * The single scan/search bar of the project pages.
 *
 * Both «Приёмка оборудования» and «Добавить оборудование» mean the same thing
 * here — scan or type a code — so they share one component instead of two
 * look-alikes that drift apart.
 */
export function ProjectScanBar({
  value,
  onChange,
  onClear,
  onKeyDown,
  onSubmit,
  placeholder,
  ariaLabel,
  hint,
  hintId,
  inputRef,
  autoFocus,
  disabled,
  testId,
  clearTestId,
}: ProjectScanBarProps) {
  return (
    <div className="shrink-0">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit?.();
        }}
        className="flex h-12 items-center gap-3 rounded-[10px] border bg-card px-3.5 transition-shadow focus-within:ring-2 focus-within:ring-ring/40"
      >
        <Barcode className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          ref={inputRef}
          data-testid={testId}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          aria-describedby={hintId}
          className="h-9 min-w-0 flex-1 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
          placeholder={placeholder}
          disabled={disabled}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          value={value}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
        {value && (
          <button
            type="button"
            aria-label="Очистить"
            data-testid={clearTestId}
            disabled={disabled}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            onClick={onClear}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <Hint
          label="Как работает сканирование и поиск"
          side="bottom"
          align="end"
          className="h-6 w-6"
        >
          {hint}
        </Hint>
      </form>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
    </div>
  );
}
