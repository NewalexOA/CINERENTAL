import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format, parseISO, startOfDay } from 'date-fns';
import { ru } from 'date-fns/locale';
import { Link } from 'react-router-dom';
import {
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  QrCode,
  Undo2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../components/ui/alert-dialog';
import { Badge } from '../../../components/ui/badge';
import { StatusBadge } from '../../../design-system/components/StatusBadge';
import { Button } from '../../../components/ui/button';
import { Calendar } from '../../../components/ui/calendar';
import { Hint } from '../../../components/ui/hint';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../../components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import { useBarcodeScanner } from '../../../hooks/useBarcodeScanner';
import { queryKeys } from '@/lib/queryKeys';
import {
  API_DATE_FORMAT,
  DATE_FORMAT,
  DATE_TIME_FORMAT,
} from '../../../lib/date-formats';
import { cn, isInteractiveTarget } from '../../../lib/utils';
import { Booking, BookingStatus, PaymentStatus } from '../../../services/bookings';
import { shipmentsService } from '../../../services/shipments';
import { Equipment } from '../../../types/equipment';
import { Project, ShipmentStatus } from '../../../types/project';
import type { ShipmentBooking, ShipmentWithBookings } from '../../../types/shipment';
import { equipmentApi } from '../../scanner/api/equipmentApi';
import { useScanFeedback } from '../../scanner/hooks/useScanFeedback';
import { BARCODE_REGEX, SCANNER_CONSTANTS } from '../../scanner/types/scanner.types';
import { equipmentService } from '../../../services/equipment';
import {
  progressCaption,
  progressSegments,
  sessionMarkKind,
} from '../utils/acceptanceProgress';
import {
  ACCEPTABLE_SCAN_STATUSES,
  classifyScanMatch,
  findProjectBookingMatches,
} from '../utils/acceptanceScan';
import {
  clearDraft,
  isFreshDraft,
  loadDraft,
  migrateLegacyProjectDraft,
  saveDraft,
  type AcceptanceDraft,
  type AcceptanceDraftInput,
} from '../utils/acceptanceDraft';
import { looksLikeScan, shouldResetBuffer } from '../utils/scanCapture';
import { ProjectScanBar } from './ProjectScanBar';
import { comparePrintOrder } from '../utils/bookingOrder';
import {
  formatReturnDate,
  getPositionStatus,
  moscowCalendarDay,
  moscowToday,
} from '../utils/positionStatus';

interface EquipmentAcceptancePanelProps {
  project: Project;
  /** Selected shipment: its status and positions drive the panel. */
  shipment: ShipmentWithBookings;
  /** Called after a successful submit — the page navigates back to the shipment. */
  onDone?: () => void;
  /** Called when the shipment becomes inapplicable — the page navigates back. */
  onCancel?: () => void;
}

/** Shape the existing UI helpers expect from a shipment position. */
function toPanelBooking(booking: ShipmentBooking): Booking {
  const raw = booking as unknown as Partial<Booking>;
  return {
    ...raw,
    id: booking.id,
    project_id: booking.project_id ?? 0,
    shipment_id: booking.shipment_id ?? 0,
    client_id: raw.client_id ?? 0,
    equipment_id: booking.equipment_id,
    start_date: booking.start_date,
    end_date: booking.end_date,
    actual_return_date: booking.actual_return_date,
    quantity: booking.quantity,
    total_amount: raw.total_amount ?? 0,
    booking_status: booking.booking_status as BookingStatus,
    payment_status: (raw.payment_status ?? PaymentStatus.PENDING) as PaymentStatus,
    created_at: raw.created_at ?? '',
    updated_at: raw.updated_at ?? '',
    equipment_name: booking.equipment_name,
    client_name: raw.client_name ?? '',
    barcode: booking.barcode,
    category_name: booking.category_name,
    serial_number: booking.serial_number,
    sort_path: booking.sort_path,
  } as Booking;
}

const UNAVAILABLE_ROW_TITLE = 'Эту бронь нельзя принять в этом статусе';

/** The layout breakpoint of the right column and the bottom action bar. */
const WIDE_LAYOUT_QUERY = '(min-width: 1280px)';

/**
 * What the scan result panel shows — the outcome of the last scan lives here,
 * not only in a toast that disappears.
 */
type ScanOutcome =
  | 'accept'
  | 'duplicate'
  | 'revert-cancel'
  | 'unavailable'
  | 'ambiguous';

type ScanPreview =
  | { kind: 'project'; bookingId: number; outcome: ScanOutcome }
  | { kind: 'foreign'; equipment: Equipment }
  | { kind: 'missing'; barcode: string };

/**
 * Stable text form of the UI state a draft stores.
 *
 * The persistence effect compares it with the last persisted snapshot: an
 * identical state (a restore, a no-op re-render) must not refresh `updated_at`,
 * because the TTL is counted from the last real edit.
 */
function draftSnapshot(
  date: Date | null,
  acceptedIds: Map<number, string>,
  revertedIds: Set<number>,
): string {
  return JSON.stringify({
    date: date ? format(date, API_DATE_FORMAT) : null,
    accepted: Array.from(acceptedIds).sort(([a], [b]) => a - b),
    reverted: Array.from(revertedIds).sort((a, b) => a - b),
  });
}

interface RestoredMarks {
  date: Date;
  acceptedIds: Map<number, string>;
  revertedIds: Set<number>;
  /** What must be written to storage so the stored draft matches the marks. */
  reconciliation: DraftReconciliation | null;
}

/**
 * A draft that no longer matches its marks: `rewrite` replaces it with the
 * surviving marks, `clear` removes it because nothing survived. A rewrite keeps
 * the draft's own `updated_at` — pruning is not an edit, so the TTL of the last
 * real change is not restarted.
 */
type DraftReconciliation =
  | { kind: 'rewrite'; input: AcceptanceDraftInput; updatedAt: string }
  | { kind: 'clear' };

/** Run a reconciliation. Storage errors stay silent: a draft never blocks work. */
function applyDraftReconciliation(
  shipmentId: number,
  reconciliation: DraftReconciliation | null,
): void {
  if (!reconciliation) return;
  if (reconciliation.kind === 'clear') {
    clearDraft(shipmentId);
    return;
  }
  saveDraft(shipmentId, reconciliation.input, reconciliation.updatedAt);
}

/**
 * Marks of a stored draft, reconciled with the current project.
 *
 * A draft cannot know what changed in the database since it was written, so a
 * mark whose side no longer matches is dropped: acceptance of a booking that now
 * has a return date, a revert of one that lost it, or any mark on a booking that
 * disappeared or has no toggle. A mark is never flipped to the opposite side —
 * that would apply an action the manager never chose.
 *
 * The function is pure: it only computes the marks and the write that would make
 * the stored draft agree with them, so the caller decides when storage is
 * touched (see the mount effect).
 *
 * `upgradeAcceptedDates` makes a draft written before per-mark dates existed
 * restore with an explicit map for every mark; the mount path uses it, while an
 * explicit banner restore leaves an otherwise intact draft as it is.
 *
 * Returns null when the draft date cannot be read: such a draft could open a
 * session that can never be submitted.
 */
function buildRestoreState(
  draft: AcceptanceDraft,
  bookings: Booking[],
  { upgradeAcceptedDates = false }: { upgradeAcceptedDates?: boolean } = {},
): RestoredMarks | null {
  const date = moscowCalendarDay(draft.acceptance_date);
  if (!date) return null;

  const currentBookings = new Map(bookings.map((booking) => [booking.id, booking]));
  const isMarkable = (id: number) => {
    const booking = currentBookings.get(id);
    return booking !== undefined && ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status);
  };

  const accepted = new Map(
    draft.accepted_ids.filter(
      (id) => isMarkable(id) && !currentBookings.get(id)?.actual_return_date,
    ).map((id) => [id, draft.accepted_booking_dates?.[id] ?? draft.acceptance_date] as const),
  );
  const reverted = new Set(
    draft.reverted_ids.filter(
      (id) => isMarkable(id) && Boolean(currentBookings.get(id)?.actual_return_date),
    ),
  );

  const pruned =
    accepted.size !== draft.accepted_ids.length ||
    reverted.size !== draft.reverted_ids.length;
  // A draft written before per-mark dates existed carries no map: the marks are
  // restored on the draft date and the mount path rewrites the draft with
  // explicit dates, so the next load is already in the current format.
  const datesMissing =
    upgradeAcceptedDates && accepted.size > 0 && draft.accepted_booking_dates === undefined;

  let reconciliation: DraftReconciliation | null = null;
  if (pruned || datesMissing) {
    reconciliation = accepted.size || reverted.size
      ? {
          kind: 'rewrite',
          input: {
            acceptance_date: draft.acceptance_date,
            accepted_ids: [...accepted.keys()],
            accepted_booking_dates: Object.fromEntries(accepted),
            reverted_ids: [...reverted],
          },
          updatedAt: draft.updated_at,
        }
      : { kind: 'clear' };
  }

  return { date, acceptedIds: accepted, revertedIds: reverted, reconciliation };
}

interface InitialAcceptanceState {
  sessionDate: Date;
  acceptedIds: Map<number, string>;
  revertedIds: Set<number>;
  /** UI state the draft already holds; an identical state is never re-written. */
  snapshot: string;
}

/**
 * Fresh session state before any stored draft is resolved.
 *
 * The session date is today in the Moscow business calendar. Storage is read
 * and migrated only after the shipment applicability check, inside the mount
 * effect, so discarded renders and unavailable shipments never touch storage.
 */
function createInitialState(): InitialAcceptanceState {
  const defaultDate = moscowToday();
  const emptyAccepted = new Map<number, string>();
  const emptyReverted = new Set<number>();
  return {
    sessionDate: defaultDate,
    acceptedIds: emptyAccepted,
    revertedIds: emptyReverted,
    snapshot: draftSnapshot(defaultDate, emptyAccepted, emptyReverted),
  };
}

/** `equipmentApi.getByBarcode` rejects with `ApiError`; 404 means "not in system". */
function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 404
  );
}

/** «…1, кроме 11»: the Russian singular predicate for numerals. */
function isSingularCount(n: number): boolean {
  const abs = Math.abs(n);
  return abs % 10 === 1 && abs % 100 !== 11;
}

/** Russian plural form: 1 позиция, 2 позиции, 5 позиций. */
function pluralize(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (isSingularCount(abs)) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

const positionsWord = (n: number) => pluralize(n, 'позиция', 'позиции', 'позиций');
/** Genitive after «из»: из 1 позиции, из 21 позиции, из 14 позиций. */
const positionsGenitive = (n: number) => (isSingularCount(n) ? 'позиции' : 'позиций');
const marksWord = (n: number) => pluralize(n, 'отметка', 'отметки', 'отметок');

/** Copy of the session result: what exactly «Подтвердить» changes. */
function buildForecast(
  accepted: number,
  reverted: number,
  total: number,
  dateLabel: string | null,
): string {
  const marked = accepted + reverted;
  if (marked === 0) {
    return 'Пока ничего не отмечено. Отметьте позиции сканом или кнопкой в строке.';
  }

  const unchanged = Math.max(total - marked, 0);
  const sentences: string[] = [];

  if (accepted > 0) {
    const verb = isSingularCount(accepted) ? 'получит' : 'получат';
    sentences.push(
      dateLabel
        ? `${accepted} ${positionsWord(accepted)} ${verb} дату возврата ${dateLabel}.`
        : `К приёмке: ${accepted}. У каждой позиции сохранится дата её отметки.`,
    );
  }

  if (reverted > 0) {
    sentences.push(
      isSingularCount(reverted)
        ? `У ${reverted} ${positionsGenitive(reverted)} будет снята дата возврата — она снова станет в аренде.`
        : `У ${reverted} позиций будет снята дата возврата — они снова станут в аренде.`,
    );
  }

  if (unchanged > 0) sentences.push(`Без изменений: ${unchanged}.`);

  return sentences.join(' ');
}

/** Label of the single button that writes to the database. */
function submitLabel(
  accepted: number,
  reverted: number,
  isRevertSession: boolean,
  isSubmitting: boolean,
): string {
  if (isSubmitting) return 'Сохранение...';
  if (accepted > 0 && reverted > 0) return `Подтвердить изменения · ${accepted + reverted}`;
  if (reverted > 0) return `Подтвердить откат · ${reverted}`;
  if (accepted > 0) return `Подтвердить приёмку · ${accepted}`;
  return isRevertSession ? 'Подтвердить откат · 0' : 'Подтвердить приёмку · 0';
}

/**
 * Whether the viewport is wide enough for the right column (≥ 1280 px).
 *
 * Defaults to the wide layout where `matchMedia` is unavailable, so the page
 * never loses the summary card in an environment without media queries.
 */
function useIsWideLayout(): boolean {
  const getMatch = () => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia(WIDE_LAYOUT_QUERY).matches;
  };

  const [isWide, setIsWide] = useState(getMatch);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia(WIDE_LAYOUT_QUERY);
    const handleChange = (event: MediaQueryListEvent) => setIsWide(event.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  return isWide;
}

interface AcceptanceScanBarProps {
  value: string;
  inputRef: RefObject<HTMLInputElement>;
  disabled: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onClear: () => void;
}

/**
 * The scan bar of the acceptance page. It is the shared `ProjectScanBar`, so
 * «Приёмка» and «Добавить» cannot drift apart visually.
 */
function AcceptanceScanBar({
  value,
  inputRef,
  disabled,
  onChange,
  onKeyDown,
  onClear,
}: AcceptanceScanBarProps) {
  return (
    <ProjectScanBar
      value={value}
      inputRef={inputRef}
      disabled={disabled}
      onChange={onChange}
      onKeyDown={onKeyDown}
      onClear={onClear}
      placeholder="Скан или поиск: название, S/N, категория"
      ariaLabel="Сканирование и поиск позиций: Enter отмечает найденную позицию"
      hint="Скан сразу отмечает позицию к приёмке. Ручной ввод фильтрует список и ничего не меняет."
      hintId="acceptance-scan-hint"
      clearTestId="acceptance-search-clear"
    />
  );
}

interface AcceptanceScanResultProps {
  preview: ScanPreview;
  booking: Booking | null;
  accepted: boolean;
  reverted: boolean;
  sessionDate: Date | null;
  shipmentStatus: ShipmentStatus;
  description?: string | null;
  disabled: boolean;
  onToggle: () => void;
  onClose: () => void;
}

/**
 * What the result panel says about a project position — read from the session
 * marks on every render, so a row button click cannot leave the panel claiming
 * a state the submit will not apply.
 */
type ResultOutcome =
  | 'accepted-session'
  | 'reverted'
  | 'accepted-db'
  | 'idle'
  | 'revert-cancel'
  | 'unavailable'
  | 'ambiguous'
  | 'foreign'
  | 'missing';

/**
 * Full-width answer to the last scan: which position it was, what happened to
 * it, and the whole composition for visual verification. It never truncates the
 * composition and never shrinks the table.
 */
function AcceptanceScanResult({
  preview,
  booking,
  accepted,
  reverted,
  sessionDate,
  shipmentStatus,
  description,
  disabled,
  onToggle,
  onClose,
}: AcceptanceScanResultProps) {
  const sessionDateLabel = sessionDate ? format(sessionDate, DATE_FORMAT) : null;
  const dbDateLabel = booking?.actual_return_date
    ? formatReturnDate(booking.actual_return_date)
    : null;
  const acceptedDateLabel = dbDateLabel ?? sessionDateLabel;

  // A scan that itself decided the outcome (revert-cancel, unavailable,
  // ambiguous, foreign, missing) keeps that outcome. Everything else — accept,
  // duplicate — is only a request for the position, so the panel reads its
  // current state from the marks instead of freezing the moment of the scan.
  const outcome: ResultOutcome = (() => {
    if (preview.kind !== 'project') return preview.kind;
    if (
      (preview.outcome === 'revert-cancel' && !reverted && booking?.actual_return_date) ||
      preview.outcome === 'unavailable' ||
      preview.outcome === 'ambiguous'
    ) {
      return preview.outcome;
    }
    if (!booking) return preview.outcome === 'duplicate' ? 'accepted-db' : 'accepted-session';
    if (reverted) return 'reverted';
    if (accepted) return 'accepted-session';
    if (booking.actual_return_date) return 'accepted-db';
    return 'idle';
  })();

  const tone =
    outcome === 'accepted-session'
      ? 'ok'
      : outcome === 'accepted-db' || outcome === 'idle'
        ? 'dup'
        : 'warn';

  const icon =
    outcome === 'accepted-session' || outcome === 'accepted-db' ? (
      <Check className="h-4 w-4" aria-hidden="true" />
    ) : outcome === 'reverted' || outcome === 'idle' || outcome === 'revert-cancel' ? (
      <Undo2 className="h-4 w-4" aria-hidden="true" />
    ) : (
      <CircleAlert className="h-4 w-4" aria-hidden="true" />
    );

  const title =
    preview.kind === 'foreign'
      ? preview.equipment.name
      : preview.kind === 'missing'
        ? 'Штрих-код не найден'
        : (booking?.equipment_name ?? `Позиция #${preview.bookingId}`);

  const meta =
    preview.kind === 'foreign'
      ? [
          preview.equipment.barcode,
          preview.equipment.serial_number ? `S/N ${preview.equipment.serial_number}` : null,
          preview.equipment.category_name ?? preview.equipment.category?.name ?? null,
          'есть в системе',
        ]
      : preview.kind === 'missing'
        ? [preview.barcode]
        : booking
          ? [
              booking.barcode,
              booking.serial_number ? `S/N ${booking.serial_number}` : null,
              booking.category_name ?? null,
              `${booking.quantity} шт.`,
            ]
          : [];

  // Optional fields (S/N, category, quantity) are not rendered as «null».
  const metaParts = meta.filter((part): part is string => Boolean(part));

  const badge = (() => {
    switch (outcome) {
      case 'accepted-session':
        return { label: 'Будет принято', variant: 'success' as const };
      case 'reverted':
        return { label: 'На откате', variant: 'info' as const };
      case 'accepted-db':
        return {
          label: `Уже принято${acceptedDateLabel ? `, ${acceptedDateLabel}` : ''}`,
          variant: 'secondary' as const,
        };
      case 'idle':
        // Same source as the row badge, so the preview cannot contradict the
        // list (COMPLETED bookings read «Завершено», not «В аренде»).
        return {
          label: booking
            ? getPositionStatus(shipmentStatus, booking.booking_status, booking.actual_return_date)
                .label
            : 'В аренде',
          variant: 'secondary' as const,
        };
      case 'revert-cancel':
        return { label: 'Откат отменён', variant: 'warning' as const };
      case 'unavailable':
        return { label: 'Нельзя принять', variant: 'destructive' as const };
      case 'ambiguous':
        return { label: 'Несколько позиций', variant: 'warning' as const };
      case 'foreign':
        return { label: 'Не из этой отгрузки', variant: 'warning' as const };
      case 'missing':
        return { label: 'Проверьте код', variant: 'destructive' as const };
    }
  })();

  // Only the outcomes that need the user's next step keep a visible line.
  const note =
    outcome === 'ambiguous'
      ? 'Выберите позицию в списке.'
      : outcome === 'foreign'
        ? 'Оборудование есть в системе, но не забронировано в этой отгрузке.'
        : null;
  // «Why» and «what happens after Submit» live on hover, not as page text.
  const badgeTip =
    outcome === 'accepted-session'
      ? `После «Подтвердить» позиция получит дату возврата ${sessionDateLabel ?? '—'}.`
      : outcome === 'reverted'
        ? `После «Подтвердить» у позиции будет снята дата возврата ${acceptedDateLabel ?? '—'}.`
        : outcome === 'unavailable'
          ? 'Эту бронь нельзя принять в этом статусе. Отметка не поставлена.'
          : null;
  const returnDateLabel = outcome === 'accepted-session' ? sessionDateLabel : null;

  const equipmentName = booking?.equipment_name || (booking ? `Позиция #${booking.equipment_id}` : '');
  const equipmentId = preview.kind === 'foreign' ? preview.equipment.id : booking?.equipment_id;
  // The card carries the same action as the row: accept, undo the session mark,
  // or revert an already accepted position. Unavailable and ambiguous results
  // offer no action, exactly as their rows do.
  const isAcceptable = Boolean(
    booking && ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status),
  );
  const cardMark: 'accept' | 'revert' | null = booking
    ? booking.actual_return_date
      ? reverted
        ? 'revert'
        : null
      : accepted
        ? 'accept'
        : null
    : null;
  const action =
    booking && isAcceptable && outcome !== 'unavailable' && outcome !== 'ambiguous'
      ? cardMark === 'accept'
        ? { label: 'Отменить', aria: `Отменить отметку о приёмке: ${equipmentName}` }
        : cardMark === 'revert'
          ? { label: 'Отменить', aria: `Отменить отметку об откате: ${equipmentName}` }
          : booking.actual_return_date
            ? { label: 'Откатить', aria: `Откатить: ${equipmentName}` }
            : { label: 'Принять', aria: `Принять: ${equipmentName}` }
      : null;

  return (
    <div
      data-testid="acceptance-scan-result"
      className="shrink-0 overflow-hidden rounded-[10px] border bg-card shadow-[0_0_0_3px_rgba(0,0,0,0.03)]"
    >
      <div className="flex items-start gap-3 border-b px-3.5 py-3">
        <span
          className={cn(
            'flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg',
            tone === 'ok' && 'bg-success-subtle text-success-subtle-foreground',
            tone === 'dup' && 'bg-muted text-muted-foreground',
            tone === 'warn' && 'bg-warning-subtle text-warning-subtle-foreground',
          )}
          aria-hidden="true"
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-tight">
            <span data-testid="acceptance-scan-result-title">
              {equipmentId ? (
                <Link
                  to={`/equipment/${equipmentId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {title}
                </Link>
              ) : (
                title
              )}
            </span>
            {badgeTip ? (
              <TooltipProvider delayDuration={200}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={0}
                      className="cursor-help rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Badge
                        variant={badge.variant}
                        className="text-[0.625rem]"
                        data-testid="acceptance-scan-badge"
                      >
                        {badge.label}
                      </Badge>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{badgeTip}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <Badge
                variant={badge.variant}
                className="text-[0.625rem]"
                data-testid="acceptance-scan-badge"
              >
                {badge.label}
              </Badge>
            )}
          </div>
          {metaParts.length > 0 && (
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground">
              <span className="inline-flex items-center gap-1 align-middle font-mono text-muted-foreground">
                <QrCode className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{metaParts[0]}</span>
              </span>
              {metaParts.slice(1).map((part) => (
                <span key={part}>{` · ${part}`}</span>
              ))}
            </div>
          )}
          {returnDateLabel && (
            <div
              className="mt-0.5 text-[0.6875rem] text-muted-foreground"
              data-testid="acceptance-scan-return-date"
            >
              Дата возврата:{' '}
              <span className="font-medium text-foreground">{returnDateLabel}</span>
            </div>
          )}
          {note && (
            <p
              className="mt-1.5 text-xs leading-snug text-foreground/80"
              data-testid="acceptance-scan-note"
            >
              {note}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {action && (
            <Button
              variant="outline"
              size="sm"
              className="h-6 text-[0.71875rem]"
              aria-label={action.aria}
              disabled={disabled}
              onClick={onToggle}
              data-testid="acceptance-preview-action"
            >
              {action.label}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-6 w-6 p-0"
            aria-label="Закрыть результат скана"
            onClick={onClose}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {description && (
        <div className="border-t bg-muted/40 px-3.5 py-3">
          <p
            data-testid="acceptance-preview-description"
            className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border bg-card px-3 py-2.5 text-xs leading-normal text-foreground/80"
          >
            {description}
          </p>
        </div>
      )}
    </div>
  );
}

function AcceptanceDatePanel({
  value,
  onConfirm,
}: {
  value?: Date;
  onConfirm: (date: Date) => void;
}) {
  return (
    <div>
      <Calendar
        mode="single"
        required
        initialFocus
        selected={value}
        defaultMonth={value}
        locale={ru}
        weekStartsOn={1}
        disabled={{ before: new Date(2020, 0, 1), after: new Date(2100, 11, 31) }}
        onSelect={(date) => {
          if (date) onConfirm(startOfDay(date));
        }}
      />
    </div>
  );
}

interface AcceptanceDateChipProps {
  sessionDate: Date | null;
  defaultDate?: Date;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (date: Date) => void;
  /** The submit is in flight: the chip neither opens nor changes the date. */
  disabled?: boolean;
  className?: string;
}

/** The session date: one date for the whole submit, changed in a popover. */
function AcceptanceDateChip({
  sessionDate,
  defaultDate,
  open,
  onOpenChange,
  onConfirm,
  disabled = false,
  className,
}: AcceptanceDateChipProps) {
  const label = sessionDate ? format(sessionDate, DATE_FORMAT) : 'Выберите дату';

  // Disabled mid-edit: a popover left open would still let a date be picked.
  useEffect(() => {
    if (disabled && open) onOpenChange(false);
  }, [disabled, open, onOpenChange]);

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (disabled && next) return;
        onOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-testid="acceptance-date-chip"
          disabled={disabled}
          aria-label={`Дата приёмки: ${label}`}
          className={cn('h-[34px] justify-start px-2.5 text-xs font-medium', className)}
        >
          <CalendarDays className="mr-1.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          {label}
          <ChevronDown className="ml-auto h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="pointer-events-auto z-[60] w-auto p-0"
        data-testid="acceptance-date-chip-popover"
      >
        <AcceptanceDatePanel value={sessionDate ?? defaultDate} onConfirm={onConfirm} />
      </PopoverContent>
    </Popover>
  );
}

interface AcceptanceResetDialogProps {
  acceptedCount: number;
  revertedCount: number;
  disabled: boolean;
  onReset: () => void;
  triggerLabel?: string;
  triggerClassName?: string;
}

/** «Сбросить отметки» with the same confirmation as before, in both layouts. */
function AcceptanceResetDialog({
  acceptedCount,
  revertedCount,
  disabled,
  onReset,
  triggerLabel = 'Сбросить отметки',
  triggerClassName,
}: AcceptanceResetDialogProps) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn('h-8 text-xs', triggerClassName)}
          data-testid="acceptance-reset"
          disabled={disabled}
        >
          {triggerLabel}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Сбросить отметки?</AlertDialogTitle>
          <AlertDialogDescription>
            {`К приёмке: ${acceptedCount}, к отмене приёмки: ${revertedCount}. Черновик будет удалён, дата приёмки сохранится.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-8 text-xs">Отмена</AlertDialogCancel>
          <AlertDialogAction className="h-8 text-xs" onClick={onReset}>
            Сбросить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface AcceptanceSummaryCardProps {
  forecast: string;
  total: number;
  acceptedCount: number;
  revertedCount: number;
  sessionDate: Date | null;
  isRevertSession: boolean;
  isSubmitting: boolean;
  onSubmit: () => void;
  onReset: () => void;
}

/**
 * «Итог сессии»: the progress, the breakdown and the forecast of exactly what
 * the submit will change — the only card with the button that writes to the DB.
 */
function AcceptanceSummaryCard({
  forecast,
  total,
  acceptedCount,
  revertedCount,
  sessionDate,
  isRevertSession,
  isSubmitting,
  onSubmit,
  onReset,
}: AcceptanceSummaryCardProps) {
  const marked = acceptedCount + revertedCount;
  const unchanged = Math.max(total - marked, 0);
  const canSubmit = marked > 0 && Boolean(sessionDate) && !isSubmitting;
  const markKind = sessionMarkKind(acceptedCount, revertedCount);
  const caption = progressCaption(markKind, isRevertSession);
  const segments = progressSegments(acceptedCount, revertedCount, total);

  return (
    <div className="rounded-[10px] border bg-card" data-testid="acceptance-summary">
      <div className="border-b px-3.5 py-2.5 text-xs font-semibold text-foreground/80">
        Итог сессии
      </div>
      <div className="flex flex-col gap-3 p-3.5">
        <div className="flex items-end gap-2">
          <span
            className="text-3xl font-bold leading-none tracking-tight"
            data-testid="acceptance-summary-marked"
          >
            {marked}
          </span>
          <span className="pb-0.5 text-[0.71875rem] leading-tight text-muted-foreground">
            из {total} {positionsGenitive(total)}
            <br />
            {caption}
          </span>
        </div>

        <div
          className="flex h-1.5 overflow-hidden rounded-full bg-muted"
          data-testid="acceptance-progress"
        >
          <div
            className="h-full bg-success"
            style={{ width: `${segments.accept}%` }}
            data-testid="acceptance-progress-bar-accept"
          />
          <div
            className="h-full bg-info"
            style={{ width: `${segments.revert}%` }}
            data-testid="acceptance-progress-bar-revert"
          />
        </div>

        <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <li className="flex items-center gap-2" data-testid="acceptance-accepted-count">
            <span className="h-[7px] w-[7px] rounded-full bg-success" aria-hidden="true" />
            К приёмке
            <b className="ml-auto font-semibold text-foreground">{acceptedCount}</b>
          </li>
          <li className="flex items-center gap-2" data-testid="acceptance-reverted-count">
            <span className="h-[7px] w-[7px] rounded-full bg-info" aria-hidden="true" />
            К откату приёмки
            <b className="ml-auto font-semibold text-foreground">{revertedCount}</b>
          </li>
          <li className="flex items-center gap-2" data-testid="acceptance-unchanged-count">
            <span className="h-[7px] w-[7px] rounded-full bg-border" aria-hidden="true" />
            Без изменений
            <b className="ml-auto font-semibold text-foreground">{unchanged}</b>
          </li>
        </ul>

        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="inline-flex w-full rounded-md">
                <Button
                  className="h-10 w-full text-[0.8125rem] disabled:pointer-events-none"
                  data-testid="acceptance-submit"
                  disabled={!canSubmit}
                  onClick={onSubmit}
                >
                  {submitLabel(acceptedCount, revertedCount, isRevertSession, isSubmitting)}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">{forecast}</TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <AcceptanceResetDialog
          acceptedCount={acceptedCount}
          revertedCount={revertedCount}
          disabled={isSubmitting || marked === 0}
          onReset={onReset}
          triggerClassName="w-full"
        />
      </div>
    </div>
  );
}

interface AcceptanceDraftCardProps {
  markCount: number;
  draftSavedAt: string | null;
  draftSaveFailed: boolean;
}

/** The draft is always named by its save time — it is not a silent footer. */
function AcceptanceDraftCard({
  markCount,
  draftSavedAt,
  draftSaveFailed,
}: AcceptanceDraftCardProps) {
  const hasDraft = markCount > 0;
  const markVerb = isSingularCount(markCount) ? 'хранится' : 'хранятся';

  return (
    <div className="rounded-[10px] border bg-card" data-testid="acceptance-draft-card">
      <div className="border-b px-3.5 py-2.5 text-xs font-semibold text-foreground/80">
        Черновик
      </div>
      <div className="p-3.5">
        {hasDraft ? (
          draftSaveFailed ? (
            <div className="flex flex-col gap-1.5">
              <div
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                data-testid="acceptance-draft-indicator"
              >
                <CircleAlert
                  className="h-3.5 w-3.5 shrink-0 text-warning"
                  aria-hidden="true"
                />
                Черновик не сохранён — отметки останутся только в этой вкладке
              </div>
              <p className="text-[0.65625rem] leading-snug text-muted-foreground">
                {markCount} {marksWord(markCount)} {markVerb} только в текущей вкладке —
                после перезагрузки они пропадут.
              </p>
            </div>
          ) : (
            <div
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="acceptance-draft-indicator"
            >
              <Check className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
              {draftSavedAt
                ? `Черновик сохранён в ${format(parseISO(draftSavedAt), 'HH:mm')}`
                : 'Черновик не сохранён в браузере'}
              <Hint label="Сколько хранится черновик" className="-my-1">
                {markCount} {marksWord(markCount)} {markVerb} в этом браузере 24 часа.
                Кнопка «Сбросить отметки» удалит черновик, но дата приёмки останется.
              </Hint>
            </div>
          )
        ) : (
          <div className="text-xs text-muted-foreground">Черновика нет</div>
        )}
      </div>
    </div>
  );
}

interface AcceptanceActionBarProps {
  total: number;
  acceptedCount: number;
  revertedCount: number;
  sessionDate: Date | null;
  defaultDate?: Date;
  isRevertSession: boolean;
  isSubmitting: boolean;
  forecast: string;
  isDateChipOpen: boolean;
  onDateChipOpenChange: (open: boolean) => void;
  onDateConfirm: (date: Date) => void;
  onSubmit: () => void;
  onReset: () => void;
}

/**
 * Below 1280 px the summary column collapses: the date, the reset and the
 * submit live in a pinned bottom bar, so the button never scrolls away.
 */
function AcceptanceActionBar({
  total,
  acceptedCount,
  revertedCount,
  sessionDate,
  defaultDate,
  isRevertSession,
  isSubmitting,
  forecast,
  isDateChipOpen,
  onDateChipOpenChange,
  onDateConfirm,
  onSubmit,
  onReset,
}: AcceptanceActionBarProps) {
  const marked = acceptedCount + revertedCount;
  const canSubmit = marked > 0 && Boolean(sessionDate) && !isSubmitting;

  return (
    <div
      data-testid="acceptance-action-bar"
      className="sticky bottom-0 z-20 flex shrink-0 flex-wrap items-center gap-3 border-t bg-card px-3 py-2"
    >
      <div className="flex items-center gap-3 whitespace-nowrap text-[0.6875rem] text-muted-foreground">
        <span>
          К приёмке <b className="text-[0.8125rem] text-foreground">{acceptedCount}</b>
        </span>
        <span>
          К откату <b className="text-[0.8125rem] text-foreground">{revertedCount}</b>
        </span>
        <span className="text-muted-foreground">из {total}</span>
      </div>

      <AcceptanceDateChip
        sessionDate={sessionDate}
        defaultDate={defaultDate}
        open={isDateChipOpen}
        onOpenChange={onDateChipOpenChange}
        onConfirm={onDateConfirm}
        disabled={isSubmitting}
        className="w-auto"
      />

      <div className="ml-auto flex items-center gap-2">
        <AcceptanceResetDialog
          acceptedCount={acceptedCount}
          revertedCount={revertedCount}
          disabled={isSubmitting || marked === 0}
          onReset={onReset}
          triggerLabel="Сбросить"
        />
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="inline-flex rounded-md">
                <Button
                  className="h-9 px-4 text-[0.8125rem] disabled:pointer-events-none"
                  data-testid="acceptance-submit"
                  disabled={!canSubmit}
                  onClick={onSubmit}
                >
                  {submitLabel(acceptedCount, revertedCount, isRevertSession, isSubmitting)}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">{forecast}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </div>
  );
}

interface AcceptanceRowProps {
  booking: Booking;
  shipmentStatus: ShipmentStatus;
  acceptedDate?: string;
  reverted: boolean;
  disabled: boolean;
  onToggle: (bookingId: number) => void;
  onPreview: (booking: Booking) => void;
}

function AcceptanceRow({
  booking,
  shipmentStatus,
  acceptedDate,
  reverted,
  disabled,
  onToggle,
  onPreview,
}: AcceptanceRowProps) {
  const isCancelled = booking.booking_status === BookingStatus.CANCELLED;
  const isAcceptableStatus = ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status);
  const isAcceptedInDb = Boolean(booking.actual_return_date);
  const isBulk = booking.quantity > 1;
  const equipmentName = booking.equipment_name || `Позиция #${booking.equipment_id}`;
  const status = getPositionStatus(
    shipmentStatus,
    booking.booking_status,
    booking.actual_return_date,
  );
  // CSS reveals «Отменить» on hover/focus; the state mirrors it so jsdom tests
  // can observe the swap. Touch devices without hover keep the session label.
  const canHover =
    typeof window.matchMedia !== 'function' || window.matchMedia('(hover: hover)').matches;
  const [hovered, setHovered] = useState(false);

  // The database state and the session mark are separate: only the button
  // reports what this session will change.
  const mark: 'accept' | 'revert' | null = isAcceptedInDb
    ? reverted
      ? 'revert'
      : null
    : acceptedDate
      ? 'accept'
      : null;

  const unavailableTitle =
    !isCancelled && !isAcceptableStatus ? UNAVAILABLE_ROW_TITLE : undefined;

  let restingLabel = '';
  let cancelLabel = '';
  let ariaLabel = '';
  if (isAcceptableStatus && mark === 'accept') {
    restingLabel = 'Будет принято';
    cancelLabel = 'Отменить';
    ariaLabel = `Отменить отметку о приёмке: ${equipmentName}`;
  } else if (isAcceptableStatus && mark === 'revert') {
    restingLabel = 'На откате';
    cancelLabel = 'Отменить';
    ariaLabel = `Отменить отметку об откате: ${equipmentName}`;
  } else if (isAcceptableStatus && isAcceptedInDb) {
    restingLabel = 'Откатить';
    ariaLabel = `Откатить: ${equipmentName}`;
  } else if (isAcceptableStatus) {
    restingLabel = 'Принять';
    ariaLabel = `Принять: ${equipmentName}`;
  }
  const action = restingLabel ? { restingLabel, cancelLabel, ariaLabel } : null;

  const stripeClass =
    mark === 'accept'
      ? 'shadow-[inset_3px_0_0_hsl(var(--success))]'
      : mark === 'revert'
        ? 'shadow-[inset_3px_0_0_hsl(var(--info))]'
        : undefined;

  return (
    <TableRow
      data-testid={`acceptance-row-${booking.id}`}
      title={unavailableTitle}
      aria-label={`Открыть карточку позиции: ${equipmentName}`}
      tabIndex={0}
      onClick={(event) => {
        if (isInteractiveTarget(event.target)) return;
        onPreview(booking);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (isInteractiveTarget(event.target)) return;
        event.preventDefault();
        onPreview(booking);
      }}
      className={cn(
        'h-8 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        // Amber marks a row with several units of unsized equipment: the
        // receiver must notice that more than one copy comes back. Session
        // marks use their own hues (green accept, sky revert), so the tints
        // never read as the same thing.
        isBulk && !mark && 'bg-warning-subtle/40',
        mark === 'accept' && 'bg-success-subtle/50',
        mark === 'revert' && 'bg-info-subtle/50',
      )}
    >
      <TableCell className={cn('py-1 font-medium', stripeClass)}>
        <div className="flex items-center gap-1.5">
          <span
            className="min-w-0 flex-1 truncate text-xs font-semibold leading-tight"
            title={equipmentName}
          >
            {equipmentName}
          </span>
          {isBulk && (
            <Badge
              variant="warning"
              className="shrink-0 px-1.5 text-[0.625rem]"
              title={`${booking.quantity} шт. — проверьте количество при приёмке`}
            >
              ×{booking.quantity}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[0.65625rem] leading-snug text-muted-foreground">
          <span className="min-w-0 truncate">
            <span className="inline-flex items-center gap-1 align-middle">
              <QrCode className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="font-mono">{booking.barcode}</span>
            </span>
            {booking.serial_number && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="font-mono">S/N {booking.serial_number}</span>
              </>
            )}
            {booking.category_name && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{booking.category_name}</span>
              </>
            )}
            {isBulk && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{booking.quantity} шт.</span>
              </>
            )}
          </span>
        </div>
      </TableCell>
      <TableCell className="py-1">
        <StatusBadge tone={status.tone} className="text-[0.625rem]">
          {status.label}
        </StatusBadge>
        {mark === 'accept' && acceptedDate && (
          <div className="text-xs">Дата отметки: {format(parseISO(acceptedDate), DATE_FORMAT)}</div>
        )}
      </TableCell>
      <TableCell className="py-1 text-right">
        {action && (
          <Button
            variant="outline"
            size="sm"
            className={cn(
              'group h-6 w-full whitespace-nowrap text-xs',
              mark === 'accept' &&
                'border-success-border bg-success-subtle text-success-subtle-foreground hover:bg-success-subtle/80',
              mark === 'revert' &&
                'border-info-border bg-info-subtle text-info-subtle-foreground hover:bg-info-subtle/80',
            )}
            aria-label={action.ariaLabel}
            aria-pressed={mark !== null}
            disabled={disabled}
            onClick={() => onToggle(booking.id)}
            onMouseEnter={() => canHover && setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            {action.cancelLabel ? (
              hovered ? (
                <span>{action.cancelLabel}</span>
              ) : (
                <>
                  <span
                    className={cn(
                      'group-focus-visible:hidden',
                      canHover && 'group-hover:hidden',
                    )}
                  >
                    {action.restingLabel}
                  </span>
                  <span
                    className={cn(
                      'hidden group-focus-visible:inline',
                      canHover && 'group-hover:inline',
                    )}
                  >
                    {action.cancelLabel}
                  </span>
                </>
              )
            ) : (
              action.restingLabel
            )}
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * Story 4–6 — acceptance of equipment of a selected shipment.
 *
 * Three zones: the page header and the scan bar never scroll, the list does,
 * and the right column holds the session summary, the date and the draft. The
 * date starts from today and the per-shipment localStorage draft is resolved
 * on mount (after the applicability check). Marks live in state until
 * «Подтвердить» sends the delta to
 * `POST /projects/{projectId}/shipments/{shipmentId}/acceptance`.
 */
export function EquipmentAcceptancePanel({
  project,
  shipment,
  onDone,
  onCancel,
}: EquipmentAcceptancePanelProps) {
  const queryClient = useQueryClient();
  const isWide = useIsWideLayout();
  const scopedBookings = useMemo<Booking[]>(
    () =>
      shipment.bookings
        .filter((booking) => booking.shipment_id === shipment.id)
        .map(toPanelBooking),
    [shipment.bookings, shipment.id],
  );

  const [initial] = useState<InitialAcceptanceState>(createInitialState);
  const [isDateChipOpen, setIsDateChipOpen] = useState(false);
  const [staleDraft, setStaleDraft] = useState<AcceptanceDraft | null>(null);
  // `updated_at` of the draft in localStorage, for the draft card time.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  // The last write to localStorage failed: the marks live only in this tab.
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [sessionDate, setSessionDate] = useState<Date | null>(initial.sessionDate);
  const [search, setSearch] = useState('');
  const [acceptedIds, setAcceptedIds] = useState(initial.acceptedIds);
  const [revertedIds, setRevertedIds] = useState<Set<number>>(initial.revertedIds);
  const [preview, setPreview] = useState<ScanPreview | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const scanSeqRef = useRef(0);
  const scanInputRef = useRef<HTMLInputElement>(null);
  // The scrolling content zone; a new scan result must be brought into view.
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const keyBurst = useRef({ text: '', at: 0 });
  const lastSearchInputAtRef = useRef(0);
  // Last UI state written to the draft; an identical state is not re-written.
  const draftSnapshotRef = useRef<string | null>(initial.snapshot);
  // The storage warning is shown once per mounted session, not per mark.
  const draftWarningShownRef = useRef(false);
  // Requirement 30 / AD-11: legacy migration and draft restore run once.
  const draftMigrationDoneRef = useRef(false);
  // Snapshot of the draft being restored asynchronously; the persistence
  // effect ignores the pre-restore render until the restored state arrives.
  const pendingRestoredSnapshotRef = useRef<string | null>(null);
  const { triggerFeedback, feedbackClass } = useScanFeedback();

  const defaultDate = useMemo(() => moscowToday(), []);
  const shipmentStatus = shipment.status;
  const canApplyAcceptance =
    shipmentStatus === ShipmentStatus.BOOKED ||
    shipmentStatus === ShipmentStatus.ACTIVE ||
    shipmentStatus === ShipmentStatus.OVERDUE ||
    shipmentStatus === ShipmentStatus.COMPLETED;
  const isRevertSession = shipmentStatus === ShipmentStatus.COMPLETED;

  const bookings = useMemo(
    () => [...scopedBookings].sort(comparePrintOrder),
    [scopedBookings],
  );

  // Resolve the selected shipment draft only after applicability is known and
  // only once at mount. The legacy project draft migrates into shipment 1,
  // and the returned existing/migrated draft is used for the restore.
  useEffect(() => {
    if (!canApplyAcceptance || draftMigrationDoneRef.current) return;
    draftMigrationDoneRef.current = true;

    const migration = migrateLegacyProjectDraft({
      projectId: project.id,
      shipmentId: shipment.id,
      shipmentNumber: shipment.number,
      liveBookingIds: bookings.map((booking) => booking.id),
    });
    const draft = migration.draft ?? loadDraft(shipment.id);
    if (!draft) return;

    // An empty draft is no draft: there is nothing to restore.
    if (draft.accepted_ids.length === 0 && draft.reverted_ids.length === 0) {
      clearDraft(shipment.id);
      return;
    }

    if (!isFreshDraft(draft)) {
      // A stale draft is offered, never applied: the session starts fresh.
      setStaleDraft(draft);
      return;
    }

    const restored = buildRestoreState(draft, bookings, {
      upgradeAcceptedDates: true,
    });
    if (!restored) {
      clearDraft(shipment.id);
      return;
    }

    // A pruned or pre-date-map draft is rewritten once with the surviving
    // marks; `updated_at` is preserved by the reconciliation itself.
    applyDraftReconciliation(shipment.id, restored.reconciliation);
    const restoredSnapshot = draftSnapshot(
      restored.date,
      restored.acceptedIds,
      restored.revertedIds,
    );
    draftSnapshotRef.current = restoredSnapshot;
    pendingRestoredSnapshotRef.current = restoredSnapshot;
    setSessionDate(restored.date);
    setAcceptedIds(restored.acceptedIds);
    setRevertedIds(restored.revertedIds);
    setStaleDraft(null);
    setDraftSaveFailed(false);
    setDraftSavedAt(draft.updated_at);
    toast.info('Черновик приёмки восстановлен');
  }, [bookings, canApplyAcceptance, project.id, shipment.id, shipment.number]);

  const totalCount = bookings.length;
  const acceptedCount = acceptedIds.size;
  const revertedCount = revertedIds.size;

  // A scan from anywhere in the list must show its result, not scroll silently
  // above the viewport: the content zone returns to the result panel.
  useEffect(() => {
    if (preview && contentScrollRef.current) contentScrollRef.current.scrollTop = 0;
  }, [preview]);

  const query = search.trim().toLowerCase();
  const visibleBookings = useMemo(() => {
    if (!query) return bookings;
    return bookings.filter((booking) =>
      [booking.equipment_name, booking.barcode, booking.serial_number, booking.category_name].some(
        (value) => typeof value === 'string' && value.toLowerCase().includes(query),
      ),
    );
  }, [bookings, query]);

  /**
   * The single scan handler behind both entrances: Enter in the scan bar and
   * the global HID hook. A project hit never leaves the list filtered — the
   * code is consumed and the full list stays visible.
   */
  const handleScan = useCallback(
    async (rawBarcode: string) => {
      if (!canApplyAcceptance || isSubmitting || !sessionDate) return;

      const barcode = rawBarcode.trim();
      // Both entrances validate here: a manual search term or a malformed code
      // must never reach the lookup.
      if (
        barcode.length < SCANNER_CONSTANTS.MIN_BARCODE_LENGTH ||
        !BARCODE_REGEX.test(barcode)
      ) {
        return;
      }

      setSearch('');
      // A scan is a real edit: an offered stale draft is no longer relevant.
      setStaleDraft(null);
      // The next code goes into the scan field, so continuous scanning works.
      scanInputRef.current?.focus();

      // Any newer scan, typing or unmount invalidates an in-flight lookup.
      const scanId = ++scanSeqRef.current;
      const matches = findProjectBookingMatches(bookings, barcode);

      if (matches.length > 1) {
        // One barcode, several bookings: marking either of them would be a guess.
        setPreview({ kind: 'project', bookingId: matches[0].id, outcome: 'ambiguous' });
        triggerFeedback('not_found');
        toast.error('Найдено несколько позиций с этим штрих-кодом');
        return;
      }

      const match = matches[0];
      if (match) {
        switch (classifyScanMatch(match, acceptedIds, revertedIds)) {
          case 'unavailable':
            setPreview({ kind: 'project', bookingId: match.id, outcome: 'unavailable' });
            triggerFeedback('not_found');
            toast.error('Эту бронь нельзя принять');
            return;
          case 'revert-cancel':
            // Scanning a position queued for revert means "accepted again".
            setPreview({ kind: 'project', bookingId: match.id, outcome: 'revert-cancel' });
            setRevertedIds((current) => {
              const next = new Set(current);
              next.delete(match.id);
              return next;
            });
            triggerFeedback('success');
            toast.info('Откат отменён');
            return;
          case 'duplicate':
            setPreview({ kind: 'project', bookingId: match.id, outcome: 'duplicate' });
            triggerFeedback('duplicate');
            toast.info('Уже принято');
            return;
          case 'accept':
            setPreview({ kind: 'project', bookingId: match.id, outcome: 'accept' });
            setAcceptedIds((current) => {
              if (current.has(match.id)) return current;
              const next = new Map(current);
              next.set(match.id, format(sessionDate, API_DATE_FORMAT));
              return next;
            });
            setRevertedIds((current) => {
              if (!current.has(match.id)) return current;
              const next = new Set(current);
              next.delete(match.id);
              return next;
            });
            triggerFeedback('success');
            return;
        }
      }

      // Not a project booking: only now ask the system whether it exists at all.
      try {
        const equipment = await equipmentApi.getByBarcode(barcode);
        if (scanId !== scanSeqRef.current) return;

        if (equipment) {
          setPreview({ kind: 'foreign', equipment });
          triggerFeedback('not_found');
          toast.error('Позиция не из этой отгрузки');
        } else {
          setPreview({ kind: 'missing', barcode });
          triggerFeedback('not_found');
          toast.error('Штрих-код не найден');
        }
      } catch (error) {
        if (scanId !== scanSeqRef.current) return;

        if (isNotFoundError(error)) {
          setPreview({ kind: 'missing', barcode });
        } else {
          // A transport error is not an answer about the code: show no result.
          setPreview(null);
        }
        triggerFeedback('not_found');
        toast.error(
          isNotFoundError(error)
            ? 'Штрих-код не найден'
            : error instanceof Error
              ? error.message
              : 'Не удалось проверить штрих-код',
        );
      }
    },
    [
      acceptedIds,
      sessionDate,
      bookings,
      canApplyAcceptance,
      isSubmitting,
      revertedIds,
      triggerFeedback,
    ],
  );

  const { start: startScanner, stop: stopScanner } = useBarcodeScanner({
    onScan: handleScan,
    autoStart: false,
    minLength: SCANNER_CONSTANTS.MIN_BARCODE_LENGTH,
  });

  // The global listener runs while the page is open and idle.
  useEffect(() => {
    if (!canApplyAcceptance || isSubmitting) return;
    startScanner();
    return () => stopScanner();
  }, [canApplyAcceptance, isSubmitting, startScanner, stopScanner]);

  const previewBooking = useMemo(() => {
    if (preview?.kind !== 'project') return null;
    return bookings.find((booking) => booking.id === preview.bookingId) ?? null;
  }, [bookings, preview]);

  // The project response carries no equipment description, so the result panel
  // loads it lazily — the same full composition the scanner page shows.
  const previewEquipmentId = previewBooking?.equipment_id;
  const { data: previewEquipment } = useQuery({
    queryKey: queryKeys.equipment.detail(previewEquipmentId),
    queryFn: () => equipmentService.getById(previewEquipmentId as number),
    enabled: previewEquipmentId !== undefined,
    staleTime: 60_000,
  });

  // A refetch can drop the previewed booking: never keep a result of a position
  // that is no longer in the project.
  useEffect(() => {
    if (preview?.kind === 'project' && !previewBooking) setPreview(null);
  }, [preview, previewBooking]);

  /**
   * A click on a row shows the same card a scan produces, including the full
   * equipment description. It only previews: marks change from the row button.
   */
  const handlePreviewBooking = useCallback(
    (booking: Booking) => {
      // A lookup still in flight must not repaint over the clicked position.
      scanSeqRef.current += 1;
      setPreview({
        kind: 'project',
        bookingId: booking.id,
        outcome: classifyScanMatch(booking, acceptedIds, revertedIds),
      });
    },
    [acceptedIds, revertedIds],
  );

  const handleSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    lastSearchInputAtRef.current = Date.now();
    setSearch(event.target.value);
    // Manual typing is search, not scanning: the last scanned result no longer applies.
    setPreview(null);
    // A lookup still in flight must not repaint the result over the typing.
    scanSeqRef.current += 1;
  };

  const handleClearSearch = () => {
    lastSearchInputAtRef.current = 0;
    setSearch('');
    setPreview(null);
    // A lookup still in flight must not repaint the result after the clear.
    scanSeqRef.current += 1;
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const now = Date.now();
    if (event.key !== 'Enter') {
      if (event.key === 'Shift') return;
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        // The buffer rule of the global capture: a pause longer than the idle
        // gap starts a new code, anything shorter continues the current one.
        const prefix = shouldResetBuffer(now - keyBurst.current.at)
          ? '' : keyBurst.current.text;
        keyBurst.current = { text: prefix + event.key, at: now };
      } else {
        keyBurst.current = { text: '', at: 0 };
      }
      return;
    }
    const burst = keyBurst.current;
    keyBurst.current = { text: '', at: 0 };
    // The same scan rule as the global capture (`looksLikeScan`): scanner-speed
    // keystrokes or a buffer long enough that it cannot be human typing.
    const burstIsScan = looksLikeScan(burst.text, now - burst.at);
    const fullValue = search.trim();
    const fullMatch = findProjectBookingMatches(bookings, fullValue).length > 0;
    const value = burstIsScan &&
      burst.text.length >= SCANNER_CONSTANTS.MIN_BARCODE_LENGTH && !fullMatch
      ? burst.text
      : fullValue;
    if (!value) return;

    // Enter is a scan only when it completes an HID burst, or when the value is
    // exactly a project barcode the manager typed or pasted on purpose. Any
    // other Enter belongs to the manual search: the text and the filter stay.
    const isHidBurst =
      Date.now() - lastSearchInputAtRef.current <= SCANNER_CONSTANTS.SCANNER_THRESHOLD_MS;
    const isProjectBarcode = findProjectBookingMatches(bookings, value).length > 0;

    if (!isHidBurst && !isProjectBarcode) return;

    event.preventDefault();
    void handleScan(value);
  };

  const wasApplicableRef = useRef(canApplyAcceptance);

  // Marks must never point at a booking that disappeared from the project or
  // changed sides in the database. The sets are computed from the current state
  // — filtering only ever shrinks them — and a prune is reported once per
  // refetch that caused it, so the marks never vanish silently.
  useEffect(() => {
    const eligible = scopedBookings.filter((booking) =>
      ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status));
    const pending = new Set(eligible.filter((b) => !b.actual_return_date).map((b) => b.id));
    const returned = new Set(eligible.filter((b) => b.actual_return_date).map((b) => b.id));

    const nextAccepted = new Map([...acceptedIds].filter(([id]) => pending.has(id)));
    const nextReverted = new Set([...revertedIds].filter((id) => returned.has(id)));

    if (nextAccepted.size === acceptedIds.size && nextReverted.size === revertedIds.size) return;

    setAcceptedIds(nextAccepted);
    setRevertedIds(nextReverted);
    toast.info('Часть отметок снята: статусы позиций изменились');
  }, [scopedBookings, acceptedIds, revertedIds]);

  // Every edit of the open session is written to the draft: the chip date,
  // toggles, scans and prunes all end in a state change here. Restores and
  // no-op renders keep the snapshot identical and do not refresh `updated_at`.
  // An untouched session (no marks) leaves no draft at all.
  useEffect(() => {
    if (!sessionDate) return;

    const snapshot = draftSnapshot(sessionDate, acceptedIds, revertedIds);
    if (pendingRestoredSnapshotRef.current !== null) {
      if (snapshot === pendingRestoredSnapshotRef.current) {
        pendingRestoredSnapshotRef.current = null;
      }
      return;
    }
    if (snapshot === draftSnapshotRef.current) return;
    draftSnapshotRef.current = snapshot;

    if (acceptedIds.size === 0 && revertedIds.size === 0) {
      clearDraft(shipment.id);
      setDraftSavedAt(null);
      setDraftSaveFailed(false);
      return;
    }

    const saved = saveDraft(shipment.id, {
      acceptance_date: format(sessionDate, API_DATE_FORMAT),
      accepted_ids: Array.from(acceptedIds.keys()),
      accepted_booking_dates: Object.fromEntries(acceptedIds),
      reverted_ids: Array.from(revertedIds),
    });

    if (saved) {
      setDraftSavedAt(new Date().toISOString());
      setDraftSaveFailed(false);
      return;
    }

    // The previous save time is no longer true for these marks: the card must
    // say the draft is not stored instead of showing a stale «сохранён в».
    setDraftSaveFailed(true);

    // A snapshot that was never written must not suppress the next attempt.
    draftSnapshotRef.current = null;
    if (!draftWarningShownRef.current) {
      draftWarningShownRef.current = true;
      toast.warning('Черновик не сохранился: отметки останутся только в этой вкладке');
    }
  }, [acceptedIds, revertedIds, sessionDate, shipment.id]);

  // The shipment may become inapplicable while the page is open (status flips
  // to DRAFT/CANCELLED): clear the session, explain why and leave the page.
  useEffect(() => {
    const wasApplicable = wasApplicableRef.current;
    wasApplicableRef.current = canApplyAcceptance;
    if (!wasApplicable || canApplyAcceptance) return;

    setIsDateChipOpen(false);
    // A shipment that flipped to DRAFT/CANCELLED must not keep a draft that
    // would resurrect marks the shipment can no longer apply.
    clearDraft(shipment.id);
    setDraftSavedAt(null);
    setStaleDraft(null);
    setSessionDate(null);
    setAcceptedIds(new Map());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
    scanSeqRef.current += 1;
    toast.info('Приёмка недоступна для этой отгрузки');
    onCancel?.();
  }, [canApplyAcceptance, onCancel, shipment.id]);

  /**
   * A row toggle marks the row in its own set and removes it from the other.
   * The submit must never send one booking as both accepted and reverted, and
   * restored or refetched data can move a row between the sets.
   */
  const toggleMark = (bookingId: number, isAcceptedInDb: boolean) => {
    if (!sessionDate) return;
    setStaleDraft(null);

    if (isAcceptedInDb) {
      setAcceptedIds((current) => {
        if (!current.has(bookingId)) return current;
        const next = new Map(current);
        next.delete(bookingId);
        return next;
      });
      setRevertedIds((current) => {
        const next = new Set(current);
        if (next.has(bookingId)) next.delete(bookingId);
        else next.add(bookingId);
        return next;
      });
      return;
    }

    setRevertedIds((current) => {
      if (!current.has(bookingId)) return current;
      const next = new Set(current);
      next.delete(bookingId);
      return next;
    });
    setAcceptedIds((current) => {
      const next = new Map(current);
      if (next.has(bookingId)) next.delete(bookingId);
      else next.set(bookingId, format(sessionDate, API_DATE_FORMAT));
      return next;
    });
  };

  /**
   * Reopen a stored draft offered by the banner. Marks are filtered with the
   * same rules the rows and the scan use. Restoring is not an edit: `updated_at`
   * stays as it was.
   */
  const restoreDraft = (draft: AcceptanceDraft): boolean => {
    const restored = buildRestoreState(draft, scopedBookings);
    if (!restored) {
      // An unreadable date would open a session that can never be submitted.
      clearDraft(shipment.id);
      setStaleDraft(null);
      return false;
    }

    // An explicit resume is a user action, so the reconciled draft is written
    // right away; `updated_at` still stays as it was.
    applyDraftReconciliation(shipment.id, restored.reconciliation);

    draftSnapshotRef.current = draftSnapshot(
      restored.date,
      restored.acceptedIds,
      restored.revertedIds,
    );

    // An in-flight lookup must not repaint the result over the restored marks.
    scanSeqRef.current += 1;
    setSearch('');
    setPreview(null);
    setDraftSavedAt(draft.updated_at);
    setDraftSaveFailed(false);
    setSessionDate(restored.date);
    setAcceptedIds(restored.acceptedIds);
    setRevertedIds(restored.revertedIds);
    setStaleDraft(null);
    return true;
  };

  /** «Начать заново» on a stale draft: drop it and keep the default session. */
  const handleStartOver = () => {
    clearDraft(shipment.id);
    setDraftSavedAt(null);
    setDraftSaveFailed(false);
    setStaleDraft(null);
  };

  /** Confirmed «Сбросить отметки»: clear the draft and the marks, keep the date. */
  const handleResetMarks = () => {
    clearDraft(shipment.id);
    scanSeqRef.current += 1;

    const emptyAccepted = new Map<number, string>();
    const emptyReverted = new Set<number>();
    // The cleared draft must not be re-created by the persistence effect.
    draftSnapshotRef.current = draftSnapshot(sessionDate, emptyAccepted, emptyReverted);

    setAcceptedIds(emptyAccepted);
    setRevertedIds(emptyReverted);
    setSearch('');
    setPreview(null);
    setDraftSavedAt(null);
    setDraftSaveFailed(false);
    setStaleDraft(null);
  };

  const resetSession = () => {
    // An in-flight lookup must not repaint the result after the submit.
    scanSeqRef.current += 1;
    setIsDateChipOpen(false);
    setStaleDraft(null);
    setDraftSavedAt(null);
    setDraftSaveFailed(false);
    setSessionDate(null);
    setAcceptedIds(new Map());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
    // A new session may write and warn again; the guard must not outlive it.
    draftSnapshotRef.current = null;
    draftWarningShownRef.current = false;
  };

  const handleSessionDateChange = (date: Date) => {
    // Changing the session date never touches already accepted positions.
    setSessionDate(date);
    setIsDateChipOpen(false);
    setStaleDraft(null);
  };

  const refreshCaches = useCallback(
    async (equipmentIds: Iterable<number> = []) => {
      const invalidations = [
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipment.detail(project.id, shipment.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipment.bookings(project.id, shipment.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipments.list(project.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.project.detail(project.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
      ];
      for (const equipmentId of new Set(equipmentIds)) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.equipment.history(equipmentId),
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.equipment.detail(equipmentId),
          }),
        );
      }
      await Promise.all(invalidations);
    },
    [project.id, queryClient, shipment.id],
  );

  const handleSubmit = async () => {
    if (!sessionDate || isSubmitting) return;

    if (acceptedIds.size === 0 && revertedIds.size === 0) {
      toast.info('Отметьте хотя бы одну позицию');
      return;
    }

    setIsSubmitting(true);
    try {
      const day = format(sessionDate, API_DATE_FORMAT);
      const needsIndividualDates = [...acceptedIds.values()].some((markDay) => markDay !== day);
      const updated = await shipmentsService.applyAcceptance(project.id, shipment.id, {
        acceptance_date: day,
        accepted_booking_ids: Array.from(acceptedIds.keys()),
        ...(needsIndividualDates
          ? { accepted_booking_dates: Object.fromEntries(acceptedIds) }
          : {}),
        reverted_booking_ids: Array.from(revertedIds),
      });
      // The marks are now facts in the database: drop the draft before the
      // refetch, so a failed refetch cannot leave a draft for applied marks.
      if (!clearDraft(shipment.id) && !draftWarningShownRef.current) {
        draftWarningShownRef.current = true;
        toast.warning('Не удалось удалить черновик');
      }
      const equipmentIds = new Set<number>();
      for (const booking of updated.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      for (const booking of bookings) {
        equipmentIds.add(booking.equipment_id);
      }
      queryClient.setQueryData(
        queryKeys.shipment.detail(project.id, shipment.id),
        updated,
      );
      await refreshCaches(equipmentIds);
      toast.success('Приёмка применена');
      resetSession();
      onDone?.();
    } catch (error) {
      // Stay on the page so the manager can fix the selection and retry.
      // Refresh caches so the manager sees the actual state of the shipment.
      await refreshCaches(bookings.map((booking) => booking.equipment_id));
      toast.error(error instanceof Error ? error.message : 'Не удалось применить приёмку');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!canApplyAcceptance) {
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        Приёмка недоступна для этой отгрузки
      </p>
    );
  }

  const markedCount = acceptedCount + revertedCount;
  const markDays = new Set(acceptedIds.values());
  const [firstDay] = markDays;
  const commonDateLabel = markDays.size === 1 ? format(parseISO(firstDay), DATE_FORMAT) : null;
  const forecast = buildForecast(
    acceptedCount,
    revertedCount,
    totalCount,
    commonDateLabel,
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <AcceptanceScanBar
        value={search}
        inputRef={scanInputRef}
        disabled={isSubmitting}
        onChange={handleSearchChange}
        onKeyDown={handleSearchKeyDown}
        onClear={handleClearSearch}
      />

      {/* The content zone scrolls as one document: the scan result, the stale
          draft banner, the narrow forecast and the list. Only the scan bar
          itself stays outside the scroll. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 xl:flex-row">
        {/* Main column */}
        <div
          ref={contentScrollRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
        >
          {/* Scan result: the outcome of the last scan stays on screen until the
              next scan, typing or «×». */}
          {preview && (
            <div data-testid="acceptance-preview" aria-live="polite" className="shrink-0">
              <div
                data-testid={
                  preview.kind === 'foreign'
                    ? 'acceptance-preview-foreign'
                    : preview.kind === 'project'
                      ? 'acceptance-preview-project'
                      : 'acceptance-preview-missing'
                }
              >
                <AcceptanceScanResult
                  preview={preview}
                  booking={previewBooking}
                  accepted={previewBooking ? acceptedIds.has(previewBooking.id) : false}
                  reverted={previewBooking ? revertedIds.has(previewBooking.id) : false}
                  sessionDate={previewBooking && acceptedIds.has(previewBooking.id)
                    ? moscowCalendarDay(acceptedIds.get(previewBooking.id)!) : sessionDate}
                  shipmentStatus={shipmentStatus}
                  description={
                    preview.kind === 'foreign'
                      ? preview.equipment.description
                      : previewEquipment?.description
                  }
                  disabled={isSubmitting || !sessionDate}
                  onToggle={() => {
                    if (previewBooking) {
                      toggleMark(previewBooking.id, Boolean(previewBooking.actual_return_date));
                    }
                  }}
                  onClose={() => setPreview(null)}
                />
              </div>
            </div>
          )}

          {staleDraft && (
            <div
              data-testid="acceptance-stale-banner"
              className="flex shrink-0 flex-col gap-3 rounded-[10px] border border-warning-border bg-warning-subtle px-3.5 py-2.5 sm:flex-row sm:items-center"
            >
              <p className="flex-1 text-xs leading-snug text-warning-subtle-foreground">
                <b className="font-semibold">
                  {`Черновик от ${format(parseISO(staleDraft.updated_at), DATE_TIME_FORMAT)}:`}
                </b>
                {` к приёмке ${staleDraft.accepted_ids.length}, к откату приёмки ${staleDraft.reverted_ids.length}. Хранится в этом браузере 24 часа — сам он уже не применится.`}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={handleStartOver}
                >
                  Начать заново
                </Button>
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    restoreDraft(staleDraft);
                  }}
                >
                  Восстановить черновик
                </Button>
              </div>
            </div>
          )}

          {/* Positions of the project, previously accepted included */}
          <div
            className={cn('shrink-0 overflow-x-auto rounded-[10px] border bg-card', feedbackClass)}
            data-testid="acceptance-list"
          >
            <Table className="min-w-[36rem] table-fixed text-xs" aria-label="Позиции отгрузки">
              <colgroup>
                <col />
                {/* The status badge is 152 px wide; with the cell's 16 px
                    padding the column must stay above 184 px or the badge
                    bleeds into the action column. */}
                <col style={{ width: 190 }} />
                <col style={{ width: 180 }} />
              </colgroup>
              <TableHeader>
                <TableRow className="h-8 bg-muted/30 hover:bg-muted/30">
                  <TableHead scope="col" className="h-8 py-0">Позиция</TableHead>
                  <TableHead scope="col" className="h-8 py-0">Состояние</TableHead>
                  <TableHead scope="col" className="h-8 py-0 text-right">Действие</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bookings.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={3}
                      className="h-24 text-center text-xs text-muted-foreground"
                    >
                      В отгрузке нет позиций
                    </TableCell>
                  </TableRow>
                ) : visibleBookings.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={3}
                      className="h-24 text-center text-xs text-muted-foreground"
                    >
                      Позиции не найдены
                    </TableCell>
                  </TableRow>
                ) : (
                  visibleBookings.map((booking) => (
                    <AcceptanceRow
                      key={booking.id}
                      booking={booking}
                      shipmentStatus={shipmentStatus}
                      acceptedDate={acceptedIds.get(booking.id)}
                      reverted={revertedIds.has(booking.id)}
                      disabled={isSubmitting || !sessionDate}
                      onToggle={(bookingId) => {
                        toggleMark(bookingId, Boolean(booking.actual_return_date));
                      }}
                      onPreview={handlePreviewBooking}
                    />
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>

        {/* Right column: summary, date and draft as separate cards */}
        {isWide && (
          <aside className="flex w-[312px] shrink-0 flex-col gap-3 overflow-auto">
            <AcceptanceSummaryCard
              forecast={forecast}
              total={totalCount}
              acceptedCount={acceptedCount}
              revertedCount={revertedCount}
              sessionDate={sessionDate}
              isRevertSession={isRevertSession}
              isSubmitting={isSubmitting}
              onSubmit={() => void handleSubmit()}
              onReset={handleResetMarks}
            />

            <div className="rounded-[10px] border bg-card p-3.5" data-testid="acceptance-date-card">
              <div className="mb-2 flex items-center gap-1.5 text-[0.6875rem] font-semibold text-muted-foreground">
                Дата приёмки
                <Hint label="Как применяется дата приёмки">
                  Смена даты применяется к следующим отметкам: уже поставленные отметки
                  сохраняют свою дату.
                </Hint>
              </div>
              <AcceptanceDateChip
                sessionDate={sessionDate}
                defaultDate={defaultDate}
                open={isDateChipOpen}
                onOpenChange={setIsDateChipOpen}
                onConfirm={handleSessionDateChange}
                disabled={isSubmitting}
              />
            </div>

            <AcceptanceDraftCard
              markCount={markedCount}
              draftSavedAt={draftSavedAt}
              draftSaveFailed={draftSaveFailed}
            />
          </aside>
        )}
      </div>

      {/* Narrow layout: the submit never scrolls away */}
      {!isWide && (
        <AcceptanceActionBar
          total={totalCount}
          acceptedCount={acceptedCount}
          revertedCount={revertedCount}
          sessionDate={sessionDate}
          defaultDate={defaultDate}
          isRevertSession={isRevertSession}
          isSubmitting={isSubmitting}
          forecast={forecast}
          isDateChipOpen={isDateChipOpen}
          onDateChipOpenChange={setIsDateChipOpen}
          onDateConfirm={handleSessionDateChange}
          onSubmit={() => void handleSubmit()}
          onReset={handleResetMarks}
        />
      )}
    </div>
  );
}
