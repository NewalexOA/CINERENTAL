import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format, startOfDay } from 'date-fns';
import { ru } from 'date-fns/locale';
import { CalendarDays, Check, Search, X } from 'lucide-react';
import { toast } from 'sonner';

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
import {
  ACCEPTABLE_SCAN_STATUSES,
  classifyScanMatch,
  findProjectBookingMatches,
} from '../utils/acceptanceScan';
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

function ScanPreviewCard({
  project,
  equipment,
  booking,
  accepted,
  reverted,
}: {
  project: Project;
  equipment: Equipment | null;
  booking: Booking | null;
  accepted: boolean;
  reverted: boolean;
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
    </div>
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
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isDateChipOpen, setIsDateChipOpen] = useState(false);
  const [sessionDate, setSessionDate] = useState<Date | null>(null);
  const [search, setSearch] = useState('');
  const [acceptedIds, setAcceptedIds] = useState<Set<number>>(() => new Set());
  const [revertedIds, setRevertedIds] = useState<Set<number>>(() => new Set());
  const [preview, setPreview] = useState<ScanPreview | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const scanSeqRef = useRef(0);
  const lastSearchInputAtRef = useRef(0);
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

  // The project may become inapplicable while the modal is open (status flips
  // to DRAFT/CANCELLED): close the session and explain why.
  useEffect(() => {
    const wasApplicable = wasApplicableRef.current;
    wasApplicableRef.current = canApplyAcceptance;
    if (!wasApplicable || canApplyAcceptance) return;

    setIsModalOpen(false);
    setIsDateDialogOpen(false);
    setIsDateChipOpen(false);
    setSessionDate(null);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
    scanSeqRef.current += 1;
    toast.info('Приёмка недоступна для этого проекта');
  }, [canApplyAcceptance]);

  const toggleIn = (
    setter: Dispatch<SetStateAction<Set<number>>>,
    bookingId: number,
  ) => {
    setter((current) => {
      const next = new Set(current);
      if (next.has(bookingId)) {
        next.delete(bookingId);
      } else {
        next.add(bookingId);
      }
      return next;
    });
  };

  const resetSession = () => {
    // An in-flight lookup must not repaint the preview after the close.
    scanSeqRef.current += 1;
    setIsModalOpen(false);
    setIsDateChipOpen(false);
    setSessionDate(null);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
    setPreview(null);
    setSearch('');
  };

  const handleDateConfirm = (date: Date) => {
    // A new session starts from the database state: no draft in story 4.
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
        onClick={() => setIsDateDialogOpen(true)}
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
                      const isAcceptedInDb = Boolean(booking.actual_return_date);
                      toggleIn(
                        isAcceptedInDb ? setRevertedIds : setAcceptedIds,
                        bookingId,
                      );
                    }}
                  />
                ))}
              </ul>
            )}
          </div>

          {/* Footer zone: summary + submit */}
          <DialogFooter className="shrink-0 items-center gap-2 sm:justify-between">
            <div className="text-xs text-muted-foreground">
              <span data-testid="acceptance-accepted-count">
                К приёмке: {acceptedIds.size}
              </span>
              <span className="mx-2">·</span>
              <span data-testid="acceptance-reverted-count">
                К отмене приёмки: {revertedIds.size}
              </span>
            </div>
            <Button
              className="h-8 text-xs"
              disabled={isSubmitting}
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
