import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format, parseISO, startOfDay } from 'date-fns';
import { ru } from 'date-fns/locale';
import { CalendarDays, Check, Search, X } from 'lucide-react';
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
import { Button } from '../../../components/ui/button';
import { Calendar } from '../../../components/ui/calendar';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { useBarcodeScanner } from '../../../hooks/useBarcodeScanner';
import { API_DATE_FORMAT, DATE_FORMAT } from '../../../lib/date-formats';
import { cn } from '../../../lib/utils';
import { Booking, BookingStatus } from '../../../services/bookings';
import { projectsService } from '../../../services/projects';
import { Equipment } from '../../../types/equipment';
import { Project, ProjectStatus } from '../../../types/project';
import { equipmentApi } from '../../scanner/api/equipmentApi';
import { useScanFeedback } from '../../scanner/hooks/useScanFeedback';
import { BARCODE_REGEX, SCANNER_CONSTANTS } from '../../scanner/types/scanner.types';
import { equipmentService } from '../../../services/equipment';
import {
  ACCEPTABLE_SCAN_STATUSES,
  classifyScanMatch,
  findProjectBookingMatches,
} from '../utils/acceptanceScan';
import {
  clearDraft,
  isFreshDraft,
  isStaleDraft,
  loadDraft,
  saveDraft,
  type AcceptanceDraft,
} from '../utils/acceptanceDraft';
import { comparePrintOrder } from '../utils/bookingOrder';
import { getPositionStatus, moscowCalendarDay } from '../utils/positionStatus';

interface EquipmentAcceptanceDialogProps {
  project: Project;
}

const UNAVAILABLE_ROW_TITLE = 'Эту бронь нельзя принять в этом статусе';

/** What the preview zone shows after a scan. */
type ScanPreview =
  | { kind: 'project'; bookingId: number }
  | { kind: 'foreign'; equipment: Equipment };

/** `equipmentApi.getByBarcode` rejects with `ApiError`; 404 means "not in system". */
function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 404
  );
}

/**
 * Stable text form of the UI state a draft stores.
 *
 * The persistence effect compares it with the last persisted snapshot: an
 * identical state (a restore, a no-op re-render) must not refresh `updated_at`,
 * because the TTL is counted from the last real edit.
 */
function draftSnapshot(
  date: Date | null,
  acceptedIds: Set<number>,
  revertedIds: Set<number>,
): string {
  return JSON.stringify({
    date: date ? format(date, API_DATE_FORMAT) : null,
    accepted: Array.from(acceptedIds).sort((a, b) => a - b),
    reverted: Array.from(revertedIds).sort((a, b) => a - b),
  });
}

function ScanPreviewCard({
  project,
  equipment,
  booking,
  accepted,
  reverted,
  description,
}: {
  project: Project;
  equipment: Equipment | null;
  booking: Booking | null;
  accepted: boolean;
  reverted: boolean;
  description?: string | null;
}) {
  if (equipment) {
    const category = equipment.category_name ?? equipment.category?.name;

    return (
      <div
        data-testid="acceptance-preview-foreign"
        className="rounded-md border border-amber-500/60 bg-amber-500/10 p-2"
      >
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium">{equipment.name}</div>
            <div className="truncate text-[10px] text-muted-foreground">
              <span className="font-mono">{equipment.barcode}</span>
              {equipment.serial_number && (
                <span className="ml-2 font-mono">S/N {equipment.serial_number}</span>
              )}
              {category && <span className="ml-2">{category}</span>}
            </div>
          </div>
          <Badge variant="warning" className="whitespace-nowrap text-[10px]">
            Не из этого проекта
          </Badge>
        </div>
        {description && <PreviewDescription text={description} />}
      </div>
    );
  }

  if (!booking) return null;

  // The card reflects the session mark first; the database status is only the
  // fallback for a position the scan did not touch.
  const badge = reverted
    ? { label: 'На откате', variant: 'warning' as const }
    : accepted
      ? { label: 'Будет принято', variant: 'success' as const }
      : getPositionStatus(project.status, booking.booking_status, booking.actual_return_date);

  return (
    <div data-testid="acceptance-preview-project" className="rounded-md border bg-card p-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium">
            {booking.equipment_name || `Позиция #${booking.equipment_id}`}
          </div>
          <div className="truncate text-[10px] text-muted-foreground">
            <span className="font-mono">{booking.barcode}</span>
            {booking.serial_number && (
              <span className="ml-2 font-mono">S/N {booking.serial_number}</span>
            )}
            {booking.category_name && <span className="ml-2">{booking.category_name}</span>}
          </div>
        </div>
        {booking.quantity > 1 && (
          <Badge variant="warning" className="whitespace-nowrap text-[10px]">
            ×{booking.quantity}
          </Badge>
        )}
        <Badge variant={badge.variant} className="whitespace-nowrap text-[10px]">
          {badge.label}
        </Badge>
      </div>
      {description && <PreviewDescription text={description} />}
    </div>
  );
}

/** Full composition of the equipment, the same field the scanner card shows. */
function PreviewDescription({ text }: { text: string }) {
  return (
    <p
      data-testid="acceptance-preview-description"
      className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap border-t pt-2 text-[10px] leading-snug text-muted-foreground"
    >
      {text}
    </p>
  );
}

function AcceptanceDatePanel({
  value,
  confirmLabel,
  onConfirm,
}: {
  value?: Date;
  confirmLabel: string;
  onConfirm: (date: Date) => void;
}) {
  const [draft, setDraft] = useState<Date | undefined>(value);

  return (
    <div>
      <Calendar
        mode="single"
        initialFocus
        selected={draft}
        defaultMonth={draft}
        locale={ru}
        weekStartsOn={1}
        disabled={{ before: new Date(2020, 0, 1), after: new Date(2100, 11, 31) }}
        onSelect={setDraft}
      />
      <div className="flex justify-end border-t p-2">
        <Button
          size="sm"
          className="h-7 text-xs"
          disabled={!draft}
          onClick={() => {
            if (draft) onConfirm(startOfDay(draft));
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

interface AcceptanceRowProps {
  booking: Booking;
  projectStatus: ProjectStatus;
  accepted: boolean;
  reverted: boolean;
  disabled: boolean;
  onToggle: (bookingId: number) => void;
}

function AcceptanceRow({
  booking,
  projectStatus,
  accepted,
  reverted,
  disabled,
  onToggle,
}: AcceptanceRowProps) {
  const isCancelled = booking.booking_status === BookingStatus.CANCELLED;
  const isAcceptableStatus = ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status);
  const isAcceptedInDb = Boolean(booking.actual_return_date);
  const isBulk = booking.quantity > 1;
  const equipmentName = booking.equipment_name || `Позиция #${booking.equipment_id}`;
  const status = getPositionStatus(
    projectStatus,
    booking.booking_status,
    booking.actual_return_date,
  );

  // A row marked for acceptance is highlighted; a row marked for revert is
  // neutral (the story matrix). A bulk row keeps its own background and marks
  // selection with a ring so the two cues never fight.
  const isMarked = isAcceptedInDb ? reverted : accepted;
  const isHighlighted = !isAcceptedInDb && accepted;
  const unavailableTitle =
    !isCancelled && !isAcceptableStatus ? UNAVAILABLE_ROW_TITLE : undefined;

  let action: { label: string; ariaLabel: string; run: () => void } | null = null;
  if (isAcceptableStatus) {
    if (isAcceptedInDb) {
      action = reverted
        ? {
            label: 'Принять',
            ariaLabel: `Снять отметку: ${equipmentName}`,
            run: () => onToggle(booking.id),
          }
        : {
            label: 'Отмена',
            ariaLabel: `Отменить приёмку: ${equipmentName}`,
            run: () => onToggle(booking.id),
          };
    } else {
      action = accepted
        ? {
            label: 'Отмена',
            ariaLabel: `Снять отметку: ${equipmentName}`,
            run: () => onToggle(booking.id),
          }
        : {
            label: 'Принять',
            ariaLabel: `Принять: ${equipmentName}`,
            run: () => onToggle(booking.id),
          };
    }
  }

  return (
    <li
      data-testid={`acceptance-row-${booking.id}`}
      title={unavailableTitle}
      className={cn(
        'flex items-center gap-3 px-3 py-2',
        isBulk && 'bg-amber-500/10',
        isHighlighted && !isBulk && 'bg-primary/5',
        isHighlighted && isBulk && 'ring-1 ring-inset ring-primary',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{equipmentName}</div>
        <div className="truncate text-[10px] text-muted-foreground">
          <span className="font-mono">{booking.barcode}</span>
          {booking.serial_number && (
            <span className="ml-2 font-mono">S/N {booking.serial_number}</span>
          )}
          {booking.category_name && <span className="ml-2">{booking.category_name}</span>}
        </div>
      </div>

      {isBulk && (
        <Badge variant="warning" className="whitespace-nowrap text-[10px]">
          ×{booking.quantity}
        </Badge>
      )}

      <Badge variant={status.variant} className="whitespace-nowrap text-[10px]">
        {status.label}
      </Badge>

      {action && (
        <Button
          variant="outline"
          size="sm"
          className="h-6 min-w-[72px] text-xs"
          aria-label={action.ariaLabel}
          aria-pressed={isMarked}
          disabled={disabled}
          onClick={action.run}
        >
          {action.label}
        </Button>
      )}
    </li>
  );
}

/**
 * Story 4 — the project acceptance button, entry date dialog and marking modal.
 *
 * The button is rendered only for `ACTIVE`/`COMPLETED` projects (spec CAP-10).
 * Marks live only in this component's state until «Подтвердить» sends the delta
 * to `POST /projects/{id}/acceptance` (story 6 adds the localStorage draft).
 */
export function EquipmentAcceptanceDialog({ project }: EquipmentAcceptanceDialogProps) {
  const queryClient = useQueryClient();

  const [isDateDialogOpen, setIsDateDialogOpen] = useState(false);
  const [isStaleDialogOpen, setIsStaleDialogOpen] = useState(false);
  const [staleDraft, setStaleDraft] = useState<AcceptanceDraft | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isDateChipOpen, setIsDateChipOpen] = useState(false);
  // The `acceptance_date` of the draft currently restored in the modal.
  const [restoredDraftDate, setRestoredDraftDate] = useState<string | null>(null);
  const [sessionDate, setSessionDate] = useState<Date | null>(null);
  const [search, setSearch] = useState('');
  const [acceptedIds, setAcceptedIds] = useState<Set<number>>(() => new Set());
  const [revertedIds, setRevertedIds] = useState<Set<number>>(() => new Set());
  const [preview, setPreview] = useState<ScanPreview | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const scanSeqRef = useRef(0);
  const lastSearchInputAtRef = useRef(0);
  // Last UI state written to the draft; an identical state is not re-written.
  const draftSnapshotRef = useRef<string | null>(null);
  // The storage warning is shown once per mounted modal session, not per mark.
  const draftWarningShownRef = useRef(false);
  const { triggerFeedback, feedbackClass } = useScanFeedback();

  const defaultDate = useMemo(
    () => moscowCalendarDay(project.end_date) ?? undefined,
    [project.end_date],
  );
  const canApplyAcceptance =
    project.status === ProjectStatus.ACTIVE || project.status === ProjectStatus.COMPLETED;

  const bookings = useMemo(
    () => [...(project.bookings ?? [])].sort(comparePrintOrder),
    [project.bookings],
  );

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
   * The single scan handler behind both entrances: Enter in the search input
   * and the global HID hook. A project hit never leaves the list filtered —
   * the code is consumed and the full list stays visible.
   */
  const handleScan = useCallback(
    async (rawBarcode: string) => {
      if (!isModalOpen || isSubmitting) return;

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

      // Any newer scan, typing or close invalidates an in-flight lookup.
      const scanId = ++scanSeqRef.current;
      const matches = findProjectBookingMatches(bookings, barcode);

      if (matches.length > 1) {
        // One barcode, several bookings: marking either of them would be a guess.
        setPreview({ kind: 'project', bookingId: matches[0].id });
        triggerFeedback('not_found');
        toast.error('Найдено несколько позиций с этим штрих-кодом');
        return;
      }

      const match = matches[0];
      if (match) {
        setPreview({ kind: 'project', bookingId: match.id });

        switch (classifyScanMatch(match, acceptedIds, revertedIds)) {
          case 'unavailable':
            triggerFeedback('not_found');
            toast.error('Эту бронь нельзя принять');
            return;
          case 'revert-cancel':
            // Scanning a position queued for revert means "accepted again".
            setRevertedIds((current) => {
              const next = new Set(current);
              next.delete(match.id);
              return next;
            });
            triggerFeedback('success');
            toast.info('Откат отменён');
            return;
          case 'duplicate':
            triggerFeedback('duplicate');
            toast.info('Уже принято');
            return;
          case 'accept':
            setAcceptedIds((current) => {
              const next = new Set(current);
              next.add(match.id);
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
          toast.error('Позиция не из этого проекта');
        } else {
          setPreview(null);
          triggerFeedback('not_found');
          toast.error('Штрих-код не найден');
        }
      } catch (error) {
        if (scanId !== scanSeqRef.current) return;

        setPreview(null);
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
    [acceptedIds, bookings, isModalOpen, isSubmitting, revertedIds, triggerFeedback],
  );

  const { start: startScanner, stop: stopScanner } = useBarcodeScanner({
    onScan: handleScan,
    autoStart: false,
    minLength: SCANNER_CONSTANTS.MIN_BARCODE_LENGTH,
  });

  // The global listener runs only while the modal is open and idle.
  useEffect(() => {
    if (!isModalOpen || isSubmitting) {
      stopScanner();
      return;
    }
    startScanner();
  }, [isModalOpen, isSubmitting, startScanner, stopScanner]);

  const previewBooking = useMemo(() => {
    if (preview?.kind !== 'project') return null;
    return bookings.find((booking) => booking.id === preview.bookingId) ?? null;
  }, [bookings, preview]);

  // The project response carries no equipment description, so the card loads
  // it lazily — the same full composition the scanner page shows.
  const previewEquipmentId = previewBooking?.equipment_id;
  const { data: previewEquipment } = useQuery({
    queryKey: ['equipment', previewEquipmentId],
    queryFn: () => equipmentService.getById(previewEquipmentId as number),
    enabled: previewEquipmentId !== undefined,
    staleTime: 60_000,
  });

  // A refetch can drop the previewed booking: never keep a card of a position
  // that is no longer in the project.
  useEffect(() => {
    if (preview?.kind === 'project' && !previewBooking) setPreview(null);
  }, [preview, previewBooking]);

  const handleSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    lastSearchInputAtRef.current = Date.now();
    setSearch(event.target.value);
    // Manual typing is search, not scanning: the last scanned card no longer applies.
    setPreview(null);
    // A lookup still in flight must not repaint the preview over the typing.
    scanSeqRef.current += 1;
  };

  const handleClearSearch = () => {
    lastSearchInputAtRef.current = 0;
    setSearch('');
    setPreview(null);
    // A lookup still in flight must not repaint the preview after the clear.
    scanSeqRef.current += 1;
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;

    const value = search.trim();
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

  // Marks must never point at a booking that disappeared from the project.
  useEffect(() => {
    const currentIds = new Set((project.bookings ?? []).map((booking) => booking.id));
    const prune = (current: Set<number>) => {
      const next = new Set(Array.from(current).filter((id) => currentIds.has(id)));
      return next.size === current.size ? current : next;
    };
    setAcceptedIds(prune);
    setRevertedIds(prune);
  }, [project.bookings]);

  // Every edit of the open session is written to the draft: the date dialog
  // confirmation, the chip date, toggles, scans and prunes all end in a state
  // change here. Restores and no-op renders keep the snapshot identical and do
  // not refresh `updated_at`. Closing the modal never clears the draft.
  // An untouched session (no marks) leaves no draft at all: the next «Принять»
  // must ask for the date instead of silently restoring an empty session.
  useEffect(() => {
    if (!isModalOpen || !sessionDate) return;

    const snapshot = draftSnapshot(sessionDate, acceptedIds, revertedIds);
    if (snapshot === draftSnapshotRef.current) return;
    draftSnapshotRef.current = snapshot;

    if (acceptedIds.size === 0 && revertedIds.size === 0) {
      clearDraft(project.id);
      return;
    }

    const saved = saveDraft(project.id, {
      acceptance_date: format(sessionDate, API_DATE_FORMAT),
      accepted_ids: Array.from(acceptedIds),
      reverted_ids: Array.from(revertedIds),
    });

    if (!saved) {
      // A snapshot that was never written must not suppress the next attempt.
      draftSnapshotRef.current = null;
      if (!draftWarningShownRef.current) {
        draftWarningShownRef.current = true;
        toast.warning('Черновик не сохранился: отметки останутся только в этой вкладке');
      }
    }
  }, [acceptedIds, isModalOpen, project.id, revertedIds, sessionDate]);

  // The project may become inapplicable while the modal is open (status flips
  // to DRAFT/CANCELLED): close the session and explain why.
  useEffect(() => {
    const wasApplicable = wasApplicableRef.current;
    wasApplicableRef.current = canApplyAcceptance;
    if (!wasApplicable || canApplyAcceptance) return;

    setIsModalOpen(false);
    setIsDateDialogOpen(false);
    setIsDateChipOpen(false);
    // A project that flipped to DRAFT/CANCELLED must not keep a draft that
    // would resurrect marks the project can no longer apply.
    clearDraft(project.id);
    setRestoredDraftDate(null);
    setSessionDate(null);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
    scanSeqRef.current += 1;
    toast.info('Приёмка недоступна для этого проекта');
  }, [canApplyAcceptance, project.id]);

  /**
   * A row toggle marks the row in its own set and removes it from the other.
   * The submit must never send one booking as both accepted and reverted, and
   * restored or refetched data can move a row between the sets.
   */
  const toggleMark = (bookingId: number, isAcceptedInDb: boolean) => {
    if (isAcceptedInDb) {
      setAcceptedIds((current) => {
        if (!current.has(bookingId)) return current;
        const next = new Set(current);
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
      const next = new Set(current);
      if (next.has(bookingId)) next.delete(bookingId);
      else next.add(bookingId);
      return next;
    });
  };

  /**
   * Reopen a stored draft in the modal. Marks are filtered with the same rules
   * the rows and the scan use — a draft can never mark a position that is gone
   * from the project or has no toggle. Restoring is not an edit: `updated_at`
   * stays as it was.
   */
  const restoreDraft = (draft: AcceptanceDraft): boolean => {
    const date = moscowCalendarDay(draft.acceptance_date);
    if (!date) {
      // An unreadable date would open a session that can never be submitted.
      clearDraft(project.id);
      setStaleDraft(null);
      setIsStaleDialogOpen(false);
      setIsDateDialogOpen(true);
      return false;
    }

    const currentBookings = new Map(
      (project.bookings ?? []).map((booking) => [booking.id, booking]),
    );
    const isMarkable = (id: number) => {
      const booking = currentBookings.get(id);
      return (
        booking !== undefined &&
        ACCEPTABLE_SCAN_STATUSES.includes(booking.booking_status)
      );
    };
    // A draft cannot know what changed in the database since it was written, so
    // a mark whose side no longer matches is dropped: acceptance of a booking
    // that now has a return date, a revert of one that lost it, or any mark on
    // a booking that disappeared or has no toggle. A mark is never flipped to
    // the opposite side — that would apply an action the manager never chose.
    const accepted = new Set(
      draft.accepted_ids.filter(
        (id) => isMarkable(id) && !currentBookings.get(id)?.actual_return_date,
      ),
    );
    const reverted = new Set(
      draft.reverted_ids.filter(
        (id) => isMarkable(id) && Boolean(currentBookings.get(id)?.actual_return_date),
      ),
    );

    draftSnapshotRef.current = draftSnapshot(date, accepted, reverted);

    // An in-flight lookup must not repaint the preview over the restored marks.
    scanSeqRef.current += 1;
    setSearch('');
    setPreview(null);
    setRestoredDraftDate(draft.acceptance_date);
    setSessionDate(date);
    setAcceptedIds(accepted);
    setRevertedIds(reverted);
    setStaleDraft(null);
    setIsStaleDialogOpen(false);
    setIsDateDialogOpen(false);
    setIsModalOpen(true);
    return true;
  };

  /** «Принять»: a fresh draft reopens silently, a stale one asks, no draft asks for the date. */
  const openSession = () => {
    const draft = loadDraft(project.id);

    if (!draft) {
      setIsDateDialogOpen(true);
      return;
    }

    // An empty draft is no draft: there is nothing to restore, only a date to pick.
    if (draft.accepted_ids.length === 0 && draft.reverted_ids.length === 0) {
      clearDraft(project.id);
      setIsDateDialogOpen(true);
      return;
    }

    if (isFreshDraft(draft)) {
      // The toast accompanies the silent restore only; an explicit resume needs none.
      if (restoreDraft(draft)) toast.info('Черновик приёмки восстановлен');
      return;
    }

    if (isStaleDraft(draft)) {
      setStaleDraft(draft);
      setIsStaleDialogOpen(true);
      return;
    }

    setIsDateDialogOpen(true);
  };

  /** «Начать заново» on a stale draft: drop it and start from the date dialog. */
  const handleStartOver = () => {
    clearDraft(project.id);
    setStaleDraft(null);
    setIsStaleDialogOpen(false);
    setIsDateDialogOpen(true);
  };

  /** Confirmed «Сбросить отметки»: clear the draft and the marks, keep the modal open. */
  const handleResetMarks = () => {
    clearDraft(project.id);
    scanSeqRef.current += 1;

    const emptyAccepted = new Set<number>();
    const emptyReverted = new Set<number>();
    // The cleared draft must not be re-created by the persistence effect.
    draftSnapshotRef.current = draftSnapshot(sessionDate, emptyAccepted, emptyReverted);

    setAcceptedIds(emptyAccepted);
    setRevertedIds(emptyReverted);
    setSearch('');
    setPreview(null);
    setRestoredDraftDate(null);
  };

  const resetSession = () => {
    // An in-flight lookup must not repaint the preview after the close.
    scanSeqRef.current += 1;
    setIsModalOpen(false);
    setIsDateChipOpen(false);
    setIsStaleDialogOpen(false);
    setStaleDraft(null);
    setRestoredDraftDate(null);
    setSessionDate(null);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
    // A new session may write and warn again; the guard must not outlive it.
    draftSnapshotRef.current = null;
    draftWarningShownRef.current = false;
  };

  const handleDateConfirm = (date: Date) => {
    // A new session starts from the database state: the first edit of it is
    // written to the draft by the persistence effect.
    setRestoredDraftDate(null);
    setSessionDate(date);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
    setSearch('');
    setIsDateDialogOpen(false);
    setIsModalOpen(true);
  };

  const handleSessionDateChange = (date: Date) => {
    // Changing the session date never touches already accepted positions.
    setSessionDate(date);
    setIsDateChipOpen(false);
  };

  const handleClose = () => {
    // A close during submit would hide the result of the in-flight request.
    if (isSubmitting) return;
    resetSession();
  };

  const handleSubmit = async () => {
    if (!sessionDate || isSubmitting) return;

    if (acceptedIds.size === 0 && revertedIds.size === 0) {
      toast.info('Отметьте хотя бы одну позицию');
      return;
    }

    setIsSubmitting(true);
    try {
      const updated = await projectsService.applyAcceptance(project.id, {
        acceptance_date: format(sessionDate, API_DATE_FORMAT),
        accepted_booking_ids: Array.from(acceptedIds),
        reverted_booking_ids: Array.from(revertedIds),
      });
      // The marks are now facts in the database: drop the draft before the
      // refetch, so a failed refetch cannot leave a draft for applied marks.
      if (!clearDraft(project.id) && !draftWarningShownRef.current) {
        draftWarningShownRef.current = true;
        toast.warning('Не удалось удалить черновик');
      }
      queryClient.setQueryData(['project', project.id], updated);
      await queryClient.invalidateQueries({ queryKey: ['project', project.id] });
      toast.success('Приёмка применена');
      resetSession();
    } catch (error) {
      // Stay open so the manager can fix the selection and retry.
      toast.error(error instanceof Error ? error.message : 'Не удалось применить приёмку');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!canApplyAcceptance) return null;

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-6 text-xs"
        data-testid="acceptance-open"
        onClick={openSession}
      >
        <Check className="mr-1 h-3 w-3" /> Принять
      </Button>

      {/* Entry step: the date dialog opens first, the modal only after it. */}
      <Dialog open={isDateDialogOpen} onOpenChange={setIsDateDialogOpen}>
        <DialogContent className="sm:max-w-[360px]">
          <DialogHeader>
            <DialogTitle>Дата приёмки</DialogTitle>
            <DialogDescription>
              Выберите дату, которая будет записана как фактическая дата возврата.
            </DialogDescription>
          </DialogHeader>
          <AcceptanceDatePanel
            value={sessionDate ?? defaultDate}
            confirmLabel="Продолжить"
            onConfirm={handleDateConfirm}
          />
        </DialogContent>
      </Dialog>

      {/* A stale draft: the manager chooses to resume it or to start over. */}
      <Dialog
        open={isStaleDialogOpen}
        onOpenChange={(open) => {
          setIsStaleDialogOpen(open);
          if (!open) setStaleDraft(null);
        }}
      >
        <DialogContent className="sm:max-w-[360px]" data-testid="acceptance-stale-dialog">
          <DialogHeader>
            <DialogTitle>Незавершённая приёмка</DialogTitle>
            {staleDraft && (
              <DialogDescription>
                {`Черновик приёмки от ${format(parseISO(staleDraft.acceptance_date), DATE_FORMAT)}: к приёмке ${staleDraft.accepted_ids.length}, к отмене приёмки ${staleDraft.reverted_ids.length}`}
              </DialogDescription>
            )}
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Черновик хранится в этом браузере 24 часа
          </p>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="h-8 text-xs" onClick={handleStartOver}>
              Начать заново
            </Button>
            <Button
              className="h-8 text-xs"
              disabled={!staleDraft}
              onClick={() => {
                if (staleDraft) restoreDraft(staleDraft);
              }}
            >
              Восстановить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isModalOpen}
        onOpenChange={(open) => {
          if (!open && !isSubmitting) handleClose();
        }}
      >
        <DialogContent className="flex h-[80vh] flex-col gap-3 sm:max-w-[760px]">
          <DialogHeader className="shrink-0">
            <DialogTitle>Приёмка оборудования</DialogTitle>
            <DialogDescription>
              Отметьте позиции, которые клиент вернул, и подтвердите приёмку.
            </DialogDescription>
            {restoredDraftDate && (
              <p
                className="text-[10px] text-muted-foreground"
                data-testid="acceptance-draft-indicator"
              >
                Черновик от {format(parseISO(restoredDraftDate), DATE_FORMAT)}
              </p>
            )}
          </DialogHeader>

          {/* Header zone: session date chip + search */}
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
            <Popover open={isDateChipOpen} onOpenChange={setIsDateChipOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 shrink-0 text-xs"
                  data-testid="acceptance-date-chip"
                >
                  <CalendarDays className="mr-1 h-3 w-3" />
                  Дата приёмки: {sessionDate ? format(sessionDate, DATE_FORMAT) : ''}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="pointer-events-auto z-[60] w-auto p-0"
                data-testid="acceptance-date-chip-popover"
              >
                <AcceptanceDatePanel
                  value={sessionDate ?? defaultDate}
                  confirmLabel="Готово"
                  onConfirm={handleSessionDateChange}
                />
              </PopoverContent>
            </Popover>

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 shrink-0 text-xs"
                  data-testid="acceptance-reset"
                  disabled={
                    isSubmitting || (acceptedIds.size === 0 && revertedIds.size === 0)
                  }
                >
                  Сбросить отметки
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Сбросить отметки?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {`К приёмке: ${acceptedIds.size}, к отмене приёмки: ${revertedIds.size}. Черновик будет удалён, дата приёмки сохранится.`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel className="h-8 text-xs">Отмена</AlertDialogCancel>
                  <AlertDialogAction className="h-8 text-xs" onClick={handleResetMarks}>
                    Сбросить
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            <div className="relative flex-1">
              <Search className="absolute left-2 top-2.5 h-3 w-3 text-muted-foreground" />
              <Input
                aria-label="Поиск позиций"
                className="h-8 pl-7 pr-7 text-xs"
                placeholder="Поиск или сканирование: название, штрихкод, S/N, категория"
                title="Поиск или сканирование: название, штрихкод, S/N, категория"
                disabled={isSubmitting}
                value={search}
                onChange={handleSearchChange}
                onKeyDown={handleSearchKeyDown}
              />
              {search && (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  data-testid="acceptance-search-clear"
                  disabled={isSubmitting}
                  className="absolute right-2 top-2 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  onClick={handleClearSearch}
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Preview zone: the last scanned position, hidden when empty */}
          {previewBooking ? (
            <div className="shrink-0" data-testid="acceptance-preview" aria-live="polite">
              <ScanPreviewCard
                project={project}
                equipment={null}
                booking={previewBooking}
                accepted={acceptedIds.has(previewBooking.id)}
                reverted={revertedIds.has(previewBooking.id)}
                description={previewEquipment?.description}
              />
            </div>
          ) : preview?.kind === 'foreign' ? (
            <div className="shrink-0" data-testid="acceptance-preview" aria-live="polite">
              <ScanPreviewCard
                project={project}
                equipment={preview.equipment}
                booking={null}
                accepted={false}
                reverted={false}
                description={preview.equipment.description}
              />
            </div>
          ) : null}

          {/* List zone: all project bookings, previously accepted included */}
          <div
            className={cn('flex-1 overflow-auto rounded-md border', feedbackClass)}
            data-testid="acceptance-list"
          >
            {bookings.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground">
                В проекте нет позиций
              </p>
            ) : visibleBookings.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground">
                Позиции не найдены
              </p>
            ) : (
              <ul className="divide-y">
                {visibleBookings.map((booking) => (
                  <AcceptanceRow
                    key={booking.id}
                    booking={booking}
                    projectStatus={project.status}
                    accepted={acceptedIds.has(booking.id)}
                    reverted={revertedIds.has(booking.id)}
                    disabled={isSubmitting}
                    onToggle={(bookingId) => {
                      toggleMark(bookingId, Boolean(booking.actual_return_date));
                    }}
                  />
                ))}
              </ul>
            )}
          </div>

          {/* Footer zone: summary + submit */}
          <DialogFooter className="shrink-0 items-center gap-2 sm:justify-between">
            <div className="text-xs text-muted-foreground">
              <div>
                <span data-testid="acceptance-accepted-count">
                  К приёмке: {acceptedIds.size}
                </span>
                <span className="mx-2">·</span>
                <span data-testid="acceptance-reverted-count">
                  К отмене приёмки: {revertedIds.size}
                </span>
              </div>
              <div className="mt-1 text-[10px]">
                Черновик хранится в этом браузере 24 часа
              </div>
            </div>
            <Button
              className="h-8 text-xs"
              disabled={isSubmitting || !sessionDate}
              onClick={() => void handleSubmit()}
            >
              {isSubmitting ? 'Сохранение...' : 'Подтвердить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
