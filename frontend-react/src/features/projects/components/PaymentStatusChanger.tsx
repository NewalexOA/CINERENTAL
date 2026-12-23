import { useState, useRef, useEffect, useCallback, useId } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { projectsService } from '../../../services/projects';
import { ProjectPaymentStatus } from '../../../types/project';
import { Button } from '../../../components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../../components/ui/select';
import { Label } from '../../../components/ui/label';
import { X, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../../lib/utils';
import { queryKeys } from '@/lib/queryKeys';
import { AxiosError } from 'axios';
import { projectPaymentStatusPresentation } from '../utils/statusPresentation';

const CAPTCHA_LENGTH = 4;

interface PaymentStatusChangerProps {
  projectId: number;
  currentStatus: ProjectPaymentStatus;
  onStatusChanged?: (newStatus: ProjectPaymentStatus) => void;
}

/**
 * Inline payment status control: the select is always visible, and the code
 * field appears beside it only while a different status waits for confirmation.
 */
export function PaymentStatusChanger({ projectId, currentStatus, onStatusChanged }: PaymentStatusChangerProps) {
  const queryClient = useQueryClient();
  const [selectedStatus, setSelectedStatus] = useState<ProjectPaymentStatus>(currentStatus);
  // The last status the server confirmed. It differs from `currentStatus`
  // between a successful save and the parent's refetch, so the code field can
  // close immediately instead of flashing a pending value.
  const [savedStatus, setSavedStatus] = useState<ProjectPaymentStatus>(currentStatus);
  const [captchaCode, setCaptchaCode] = useState('');
  const [isShaking, setIsShaking] = useState(false);
  const [captchaError, setCaptchaError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const shakeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fieldId = useId();
  const selectId = `${fieldId}-select`;
  const codeId = `${fieldId}-code`;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const labelId = `${fieldId}-label`;
  const valueId = `${fieldId}-value`;

  const needsCode = selectedStatus !== savedStatus;
  const selectedLabel = projectPaymentStatusPresentation[selectedStatus]?.label ?? selectedStatus;

  useEffect(() => {
    return () => {
      if (shakeTimeoutRef.current) clearTimeout(shakeTimeoutRef.current);
      if (focusTimeoutRef.current) clearTimeout(focusTimeoutRef.current);
    };
  }, []);

  // The server value wins whenever it changes; an unfinished code is dropped.
  useEffect(() => {
    setSavedStatus(currentStatus);
    setSelectedStatus(currentStatus);
    setCaptchaCode('');
    setCaptchaError(false);
  }, [currentStatus]);

  const updateMutation = useMutation({
    mutationFn: (code: string) => projectsService.updatePaymentStatus(projectId, selectedStatus, code),
    onSuccess: (updatedProject) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
      toast.success('Статус оплаты обновлен');
      if (updatedProject.payment_status) {
        // Do not wait for the refetch: the select must stop claiming a pending
        // value as soon as the server has accepted it.
        setSavedStatus(updatedProject.payment_status);
        setSelectedStatus(updatedProject.payment_status);
        if (onStatusChanged) onStatusChanged(updatedProject.payment_status);
      }
      setCaptchaCode('');
      setCaptchaError(false);
    },
    onError: (error: AxiosError<{ detail?: string }>) => {
      const errorType = error.response?.headers?.['x-error-type'];
      if (errorType === 'CAPTCHA_ERROR') {
        setIsShaking(true);
        setCaptchaError(true);
        setCaptchaCode('');
        shakeTimeoutRef.current = setTimeout(() => {
          setIsShaking(false);
          inputRef.current?.focus();
        }, 500);
      } else {
        const message = error.response?.data?.detail || 'Ошибка при обновлении статуса оплаты';
        toast.error(message);
      }
    }
  });

  const resetSelection = useCallback(() => {
    setSelectedStatus(savedStatus);
    setCaptchaCode('');
    setCaptchaError(false);
    triggerRef.current?.focus();
  }, [savedStatus]);

  const handleStatusChange = (value: string) => {
    const next = value as ProjectPaymentStatus;
    setSelectedStatus(next);
    setCaptchaCode('');
    setCaptchaError(false);
    if (next !== savedStatus) {
      // The listbox closes asynchronously; focus the code after it is gone.
      focusTimeoutRef.current = setTimeout(() => inputRef.current?.focus(), 100);
    }
  };

  const handleCaptchaChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    // One input, digits only: a code is an identifier string, not a number.
    const value = e.target.value.replace(/[^0-9]/g, '').slice(0, CAPTCHA_LENGTH);
    setCaptchaCode(value);
    setCaptchaError(false);

    // The fourth digit is the explicit confirmation of the chosen status.
    if (value.length === CAPTCHA_LENGTH && !updateMutation.isPending) {
      updateMutation.mutate(value);
    }
  }, [updateMutation]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !needsCode) return;
    // While the listbox is open, Escape belongs to Radix.
    if (e.target === triggerRef.current) return;
    e.preventDefault();
    resetSelection();
  };

  const isPending = updateMutation.isPending;
  const message = captchaError
    ? 'Неверный код. Попробуйте снова.'
    : isPending
      ? 'Проверка кода...'
      : needsCode
        ? `Выбран статус «${selectedLabel}», введите 4 цифры кода.`
        : '';

  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1"
      onKeyDown={handleKeyDown}
    >
      <span className="flex items-center gap-x-1.5 whitespace-nowrap">
        <Label htmlFor={selectId} id={labelId} className="text-xs font-normal text-muted-foreground">
          Оплата:
        </Label>
        <Select
          value={selectedStatus}
          onValueChange={handleStatusChange}
          disabled={isPending}
        >
          <SelectTrigger
            ref={triggerRef}
            id={selectId}
            aria-labelledby={`${labelId} ${valueId}`}
            className="h-8 w-[164px] text-xs text-foreground"
          >
            <SelectValue id={valueId} />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(projectPaymentStatusPresentation).map(([key, val]) => (
              <SelectItem key={key} value={key}>
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn('h-2.5 w-2.5 rounded-full', val.dotClassName)} />
                  {val.label}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {needsCode && (
          <span className="text-[0.625rem] font-medium text-warning-subtle-foreground">
            не сохранён
          </span>
        )}
      </span>

      {needsCode && (
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="flex items-center gap-x-1.5 whitespace-nowrap">
            <Label htmlFor={codeId} className="text-xs font-normal text-muted-foreground">
              Код:
            </Label>
            <span
              className={cn(
                'relative flex h-8 items-center justify-center gap-2 rounded-md border bg-background px-2 transition-colors',
                'focus-within:border-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-1',
                (captchaError || isShaking) && 'border-destructive',
                isShaking && 'animate-shake',
                isPending && 'pointer-events-none opacity-50'
              )}
              onClick={() => inputRef.current?.focus()}
            >
              <input
                ref={inputRef}
                id={codeId}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={CAPTCHA_LENGTH}
                value={captchaCode}
                onChange={handleCaptchaChange}
                disabled={isPending}
                autoComplete="one-time-code"
                enterKeyHint="done"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={captchaError}
                aria-describedby={
                  captchaError ? `${hintId} ${errorId}` : hintId
                }
                className="absolute inset-0 h-full w-full cursor-text opacity-0"
              />

              {isPending ? (
                <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-hidden="true" />
              ) : (
                <span className="flex gap-2" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => (
                    <span
                      key={i}
                      className={cn(
                        'h-2.5 w-2.5 rounded-full transition-all duration-150',
                        captchaError
                          ? 'bg-destructive'
                          : i < captchaCode.length
                            ? 'bg-primary'
                            : 'border border-muted-foreground/60 bg-transparent'
                      )}
                    />
                  ))}
                </span>
              )}
            </span>

            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground"
              aria-label="Отменить изменение статуса оплаты"
              onClick={resetSelection}
              disabled={isPending}
            >
              <X className="h-3 w-3" />
            </Button>
          </span>

          <span id={hintId} className="sr-only">
            Код подтверждения, 4 цифры
          </span>
          <span
            id={errorId}
            role="status"
            aria-live="polite"
            className={cn(
              'basis-full text-xs leading-snug',
              captchaError ? 'text-destructive-subtle-foreground' : 'sr-only'
            )}
          >
            {message}
          </span>
        </span>
      )}

      {!needsCode && message ? (
        <span role="status" aria-live="polite" className="sr-only">{message}</span>
      ) : null}
    </div>
  );
}
