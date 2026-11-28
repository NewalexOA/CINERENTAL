import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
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
import { API_DATE_FORMAT, DATE_FORMAT } from '../../../lib/date-formats';
import { cn } from '../../../lib/utils';
import { Booking, BookingStatus } from '../../../services/bookings';
import { projectsService } from '../../../services/projects';
import { Project, ProjectStatus } from '../../../types/project';
import { comparePrintOrder } from '../utils/bookingOrder';
import { getPositionStatus, moscowCalendarDay } from '../utils/positionStatus';

interface EquipmentAcceptanceDialogProps {
  project: Project;
}

/** Statuses the acceptance endpoint accepts (it rejects PENDING/CONFIRMED/CANCELLED). */
const ACCEPTABLE_STATUSES: BookingStatus[] = [
  BookingStatus.ACTIVE,
  BookingStatus.OVERDUE,
  BookingStatus.COMPLETED,
];

const UNAVAILABLE_ROW_TITLE = 'Эту бронь нельзя принять в этом статусе';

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
  const isAcceptableStatus = ACCEPTABLE_STATUSES.includes(booking.booking_status);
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
  const [isSubmitting, setIsSubmitting] = useState(false);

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
    setSearch('');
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
    setIsModalOpen(false);
    setIsDateChipOpen(false);
    setSessionDate(null);
    setAcceptedIds(new Set());
    setRevertedIds(new Set());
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
                placeholder="Поиск: название, штрихкод, серийный номер, категория"
                disabled={isSubmitting}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <button
                  type="button"
                  aria-label="Очистить поиск"
                  data-testid="acceptance-search-clear"
                  disabled={isSubmitting}
                  className="absolute right-2 top-2 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  onClick={() => setSearch('')}
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* List zone: all project bookings, previously accepted included */}
          <div className="flex-1 overflow-auto rounded-md border" data-testid="acceptance-list">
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
