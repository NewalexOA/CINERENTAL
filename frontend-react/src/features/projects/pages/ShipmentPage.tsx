import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  Check,
  Loader2,
  Plus,
  Printer,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { PaginationControls } from '../../../components/ui/pagination-controls';
import { format, isValid, parseISO } from 'date-fns';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import { PageHeader } from '../../../design-system/components/PageHeader';
import { StatusBadge } from '../../../design-system/components/StatusBadge';
import { bookingsService } from '../../../services/bookings';
import { clientsService } from '../../../services/clients';
import { projectsService, PaginatedResponse } from '../../../services/projects';
import { shipmentsService } from '../../../services/shipments';
import { ClientStatus } from '../../../types/client';
import { ShipmentStatus } from '../../../types/project';
import {
  ShipmentBooking,
  ShipmentBookingSearchParams,
  ShipmentDateConflict,
  ShipmentUpdate,
  ShipmentWithBookings,
} from '../../../types/shipment';
import { formatPeriod } from '../utils/addEquipmentSummary';
import { DATE_TIME_FORMAT } from '../../../lib/date-formats';
import { queryKeys } from '@/lib/queryKeys';
import { getPositionStatus } from '../utils/positionStatus';
import {
  isDifferentFromShipmentPeriod,
  positionDateErrorMessage,
  POSITION_PERIOD_ERRORS,
  validatePositionPeriod,
} from '../utils/positionPeriod';
import {
  getShipmentStatusPresentation,
  isShipmentMutableStatus,
} from '../utils/statusPresentation';
import { ClientCombobox, ClientOption } from '../components/ClientCombobox';
import { InlineEditableText } from '../components/InlineEditableText';
import { InlinePeriodPicker } from '../components/InlinePeriodPicker';
import { validateShipmentHeaderPeriod } from '../utils/shipmentHeader';

type ShipmentField =
  | 'name'
  | 'contact'
  | 'period'
  | 'description'
  | 'notes'
  | 'position';

const SHIPMENT_SAVE_ERROR = 'Ошибка обновления отгрузки';
const EQUIPMENT_PAGE_SIZE = 20;
const EQUIPMENT_SEARCH_MIN_LENGTH = 3;
const EQUIPMENT_SEARCH_DEBOUNCE_MS = 300;

function shipmentSaveErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : SHIPMENT_SAVE_ERROR;
}

function isClosedBookingStatus(status: string | null | undefined): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED';
}

const CONFLICT_REASON_LABELS: Record<string, string> = {
  equipment_unavailable: 'Оборудование недоступно на выбранный период',
};

function formatConflictReason(reason: string): string {
  return CONFLICT_REASON_LABELS[reason] ?? reason;
}

function formatConflictDateTime(value: string): string {
  try {
    const parsed = parseISO(value);
    if (!isValid(parsed)) return value;
    return format(parsed, DATE_TIME_FORMAT);
  } catch {
    return value;
  }
}

function formatConflictPeriod(start: string, end: string): string {
  return `${formatConflictDateTime(start)} – ${formatConflictDateTime(end)}`;
}

export default function ShipmentPage() {
  const { id, shipmentId } = useParams<{ id: string; shipmentId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projectId = Number(id);
  const numericShipmentId = Number(shipmentId);
  const isValidIds =
    Number.isFinite(projectId) &&
    projectId > 0 &&
    Number.isFinite(numericShipmentId) &&
    numericShipmentId > 0;

  const [dateConflicts, setDateConflicts] = useState<ShipmentDateConflict[]>([]);
  const [isConflictsOpen, setIsConflictsOpen] = useState(false);
  const [isDeleteShipmentOpen, setIsDeleteShipmentOpen] = useState(false);
  const [isCancelShipmentOpen, setIsCancelShipmentOpen] = useState(false);
  const [positionToDelete, setPositionToDelete] = useState<ShipmentBooking | null>(
    null,
  );
  const [contactOpen, setContactOpen] = useState(false);
  const [savingFields, setSavingFields] = useState<Set<ShipmentField>>(() => new Set());
  const positionSaveCountRef = useRef(0);
  const [equipmentPage, setEquipmentPage] = useState(1);
  const [equipmentPageSize, setEquipmentPageSize] = useState(EQUIPMENT_PAGE_SIZE);
  const [equipmentSearch, setEquipmentSearch] = useState('');
  const [debouncedEquipmentSearch, setDebouncedEquipmentSearch] = useState('');
  const patchQueueRef = useRef<Promise<void>>(Promise.resolve());

  const {
    data: shipment,
    isLoading,
    error,
  } = useQuery({
    queryKey: queryKeys.shipment.detail(projectId, numericShipmentId),
    queryFn: () => shipmentsService.getById(projectId, numericShipmentId),
    enabled: isValidIds,
  });

  const { data: project } = useQuery({
    queryKey: queryKeys.project.detail(projectId),
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  const {
    data: clients,
    isLoading: isClientsLoading,
    error: clientsError,
  } = useQuery({
    queryKey: queryKeys.clients.active(),
    queryFn: async () => {
      const all = await clientsService.getAll();
      return all.filter((client) => client.status === ClientStatus.ACTIVE);
    },
    enabled: contactOpen,
  });

  const isSaving = (field: ShipmentField) => savingFields.has(field);

  const markSaving = (field: ShipmentField, pending: boolean) => {
    setSavingFields((current) => {
      const next = new Set(current);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  const beginPositionSave = () => {
    positionSaveCountRef.current += 1;
    if (positionSaveCountRef.current === 1) {
      markSaving('position', true);
    }
  };

  const endPositionSave = () => {
    positionSaveCountRef.current = Math.max(0, positionSaveCountRef.current - 1);
    if (positionSaveCountRef.current === 0) {
      markSaving('position', false);
    }
  };

  const trimmedEquipmentSearch = equipmentSearch.trim();
  useEffect(() => {
    const trimmed = equipmentSearch.trim();
    if (trimmed.length < EQUIPMENT_SEARCH_MIN_LENGTH) {
      setDebouncedEquipmentSearch('');
      return;
    }
    const timer = window.setTimeout(
      () => setDebouncedEquipmentSearch(trimmed),
      EQUIPMENT_SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [equipmentSearch]);
  const activeEquipmentQuery =
    debouncedEquipmentSearch.length >= EQUIPMENT_SEARCH_MIN_LENGTH
      ? debouncedEquipmentSearch
      : undefined;

  const {
    data: bookingsPage,
    isLoading: isBookingsLoading,
    isFetching: isBookingsFetching,
    error: bookingsError,
  } = useQuery({
    queryKey: queryKeys.shipment.bookings(projectId, numericShipmentId, {
      page: equipmentPage,
      size: equipmentPageSize,
      query: activeEquipmentQuery,
    }),
    queryFn: () => {
      const params: ShipmentBookingSearchParams = {
        page: equipmentPage,
        size: equipmentPageSize,
      };
      if (activeEquipmentQuery) params.query = activeEquipmentQuery;
      return shipmentsService.getBookingsPaginated(
        projectId,
        numericShipmentId,
        params,
      );
    },
    enabled: isValidIds,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    // fastapi-pagination returns pages=0 for an empty result while page is ge=1.
    const totalPages = Math.max(1, bookingsPage?.pages ?? 1);
    if (equipmentPage > totalPages) {
      setEquipmentPage(totalPages);
    }
  }, [bookingsPage?.pages, equipmentPage]);

  const handleEquipmentSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    setEquipmentSearch(event.target.value);
    setEquipmentPage(1);
  };

  const handleClearEquipmentSearch = () => {
    setEquipmentSearch('');
    setEquipmentPage(1);
  };

  const invalidateShipmentRelatedCaches = async (
    equipmentIds: Set<number>,
    options: { includeShipmentDetail?: boolean } = {},
  ) => {
    const { includeShipmentDetail = true } = options;
    const invalidations = [
      ...(includeShipmentDetail
        ? [
            queryClient.invalidateQueries({
              queryKey: queryKeys.shipment.detail(projectId, numericShipmentId),
            }),
            queryClient.invalidateQueries({
              queryKey: queryKeys.shipment.bookings(projectId, numericShipmentId),
            }),
          ]
        : []),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipments.list(projectId),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.all() }),
    ];
    for (const equipmentId of equipmentIds) {
      invalidations.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.equipment.history(equipmentId),
        }),
      );
      // Prefix key covers equipment detail, history and timeline.
      invalidations.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.equipment.detail(equipmentId),
        }),
      );
    }
    await Promise.all(invalidations);
  };

  /** Shipment mutations are serialized so a later request never overwrites an earlier one. */
  const runSerializedShipmentMutation = <T,>(
    task: () => Promise<T>,
  ): Promise<T> => {
    const run = patchQueueRef.current.then(task);
    patchQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  /** Field PATCHes are serialized so a later save never overwrites an earlier one. */
  const saveShipmentFields = (payload: ShipmentUpdate): Promise<ShipmentWithBookings> => {
    return runSerializedShipmentMutation(async () => {
      const updated = await shipmentsService.update(
        projectId,
        numericShipmentId,
        payload,
      );
      queryClient.setQueryData(
        queryKeys.shipment.detail(projectId, numericShipmentId),
        updated,
      );
      const conflicts = updated.date_conflicts ?? [];
      if (conflicts.length > 0) {
        setDateConflicts(conflicts);
        setIsConflictsOpen(true);
        toast.warning('Период обновлён, но часть позиций сохранена с прежними датами');
      } else {
        setDateConflicts([]);
        toast.success('Отгрузка обновлена', { duration: 2000 });
      }
      const equipmentIds = new Set<number>();
      for (const booking of updated.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      for (const booking of shipment?.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      await invalidateShipmentRelatedCaches(equipmentIds);
      return updated;
    });
  };

  const cancelShipmentMutation = useMutation({
    mutationFn: () =>
      runSerializedShipmentMutation(() =>
        shipmentsService.update(projectId, numericShipmentId, {
          status: ShipmentStatus.CANCELLED,
        }),
      ),
    onSuccess: async (updated) => {
      queryClient.setQueryData(
        queryKeys.shipment.detail(projectId, numericShipmentId),
        updated,
      );
      setIsCancelShipmentOpen(false);
      toast.success('Отгрузка отменена', { duration: 2000 });
      const equipmentIds = new Set<number>(
        (updated.bookings ?? []).map((booking) => booking.equipment_id),
      );
      for (const booking of shipment?.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      await invalidateShipmentRelatedCaches(equipmentIds);
    },
    onError: (err) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Ошибка отмены отгрузки';
      toast.error(message);
      console.error(err);
    },
  });

  const deleteShipmentMutation = useMutation({
    mutationFn: () =>
      runSerializedShipmentMutation(() =>
        shipmentsService.delete(projectId, numericShipmentId),
      ),
    onSuccess: async () => {
      const equipmentIds = new Set<number>();
      // Shipment detail includes completed/closed positions of this shipment.
      for (const booking of shipment?.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      // Do not refetch the deleted shipment key after removal.
      queryClient.removeQueries({
        queryKey: queryKeys.shipment.detail(projectId, numericShipmentId),
      });
      queryClient.removeQueries({
        queryKey: queryKeys.shipment.bookings(projectId, numericShipmentId),
      });
      setIsDeleteShipmentOpen(false);
      toast.success('Отгрузка удалена', { duration: 2000 });
      navigate(`/projects/${projectId}`);
      await invalidateShipmentRelatedCaches(equipmentIds, {
        includeShipmentDetail: false,
      });
    },
    onError: (err) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Ошибка удаления отгрузки';
      toast.error(message);
      console.error(err);
    },
  });

  const updatePositionPeriodMutation = useMutation({
    mutationFn: ({
      bookingId,
      startDate,
      endDate,
    }: {
      bookingId: number;
      equipmentId: number;
      startDate: string;
      endDate: string;
    }) =>
      runSerializedShipmentMutation(() =>
        bookingsService.update(bookingId, {
          start_date: startDate,
          end_date: endDate,
        }),
      ),
    onMutate: () => {
      beginPositionSave();
    },
    onSettled: () => {
      endPositionSave();
    },
    onSuccess: async (updated, variables) => {
      const nextStart = updated?.start_date ?? variables.startDate;
      const nextEnd = updated?.end_date ?? variables.endDate;
      const currentDetail = queryClient.getQueryData<ShipmentWithBookings>(
        queryKeys.shipment.detail(projectId, numericShipmentId),
      );
      const reference = currentDetail ?? shipment;
      const hasDifferentDates = reference
        ? isDifferentFromShipmentPeriod(
            nextStart,
            nextEnd,
            reference.start_date,
            reference.end_date,
          )
        : false;
      const applyPositionDates = (booking: ShipmentBooking): ShipmentBooking =>
        booking.id === variables.bookingId
          ? {
              ...booking,
              start_date: nextStart,
              end_date: nextEnd,
              has_different_dates: hasDifferentDates,
            }
          : booking;

      queryClient.setQueryData<ShipmentWithBookings>(
        queryKeys.shipment.detail(projectId, numericShipmentId),
        (current) =>
          current
            ? {
                ...current,
                bookings: (current.bookings ?? []).map(applyPositionDates),
              }
            : current,
      );
      queryClient.setQueriesData<PaginatedResponse<ShipmentBooking>>(
        { queryKey: queryKeys.shipment.bookings(projectId, numericShipmentId) },
        (current) =>
          current
            ? {
                ...current,
                items: (current.items ?? []).map(applyPositionDates),
              }
            : current,
      );
      await invalidateShipmentRelatedCaches(new Set([variables.equipmentId]));
      toast.success('Даты позиции обновлены', { duration: 2000 });
    },
  });

  const handleSavePositionPeriod = async (
    booking: ShipmentBooking,
    start: string | null,
    end: string | null,
  ) => {
    if (!start || !end) return;
    if (!shipment || !isShipmentMutableStatus(shipment.status)) {
      const message = POSITION_PERIOD_ERRORS.closedShipment;
      toast.error(message);
      throw new Error(message);
    }
    if (booking.actual_return_date) {
      const message = POSITION_PERIOD_ERRORS.acceptedPosition;
      toast.error(message);
      throw new Error(message);
    }
    if (isClosedBookingStatus(booking.booking_status)) {
      const message = POSITION_PERIOD_ERRORS.closedPosition;
      toast.error(message);
      throw new Error(message);
    }
    try {
      await updatePositionPeriodMutation.mutateAsync({
        bookingId: booking.id,
        equipmentId: booking.equipment_id,
        startDate: start,
        endDate: end,
      });
    } catch (err) {
      toast.error(positionDateErrorMessage(err));
      console.error(err);
      throw err;
    }
  };

  const deletePositionMutation = useMutation({
    mutationFn: (booking: ShipmentBooking) =>
      runSerializedShipmentMutation(() => bookingsService.delete(booking.id)),
    onMutate: () => {
      beginPositionSave();
    },
    onSettled: () => {
      endPositionSave();
    },
    onSuccess: async (_result, booking) => {
      queryClient.setQueryData(
        queryKeys.shipment.detail(projectId, numericShipmentId),
        (current: ShipmentWithBookings | undefined) =>
          current
            ? {
                ...current,
                bookings: (current.bookings ?? []).filter(
                  (item) => item.id !== booking.id,
                ),
              }
            : current,
      );
      setPositionToDelete(null);
      toast.success('Позиция удалена', { duration: 2000 });
      await invalidateShipmentRelatedCaches(new Set([booking.equipment_id]));
    },
    onError: (err) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Ошибка удаления позиции';
      toast.error(message);
      console.error(err);
    },
  });

  const handleSaveName = async (nextName: string) => {
    if (isSaving('name')) return;
    markSaving('name', true);
    try {
      await saveShipmentFields({ name: nextName });
    } catch (err) {
      toast.error(shipmentSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('name', false);
    }
  };

  const handleSaveDescription = async (nextDescription: string) => {
    if (isSaving('description')) return;
    markSaving('description', true);
    try {
      await saveShipmentFields({ description: nextDescription });
    } catch (err) {
      toast.error(shipmentSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('description', false);
    }
  };

  const handleSaveNotes = async (nextNotes: string) => {
    if (isSaving('notes')) return;
    markSaving('notes', true);
    try {
      await saveShipmentFields({ notes: nextNotes });
    } catch (err) {
      toast.error(shipmentSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('notes', false);
    }
  };

  const handleSelectContact = async (client: ClientOption) => {
    setContactOpen(false);
    if (!shipment || isSaving('contact') || client.id === shipment.contact_client_id) {
      return;
    }
    markSaving('contact', true);
    try {
      await saveShipmentFields({ contact_client_id: client.id });
    } catch (err) {
      toast.error(shipmentSaveErrorMessage(err));
      console.error(err);
    } finally {
      markSaving('contact', false);
    }
  };

  const handleSavePeriod = async (start: string | null, end: string | null) => {
    if (isSaving('period') || !start || !end) return;
    if (!shipment || !isShipmentMutableStatus(shipment.status)) {
      const message = 'Даты завершённой или отменённой отгрузки изменить нельзя';
      toast.error(message);
      throw new Error(message);
    }
    markSaving('period', true);
    try {
      await saveShipmentFields({ start_date: start, end_date: end });
    } catch (err) {
      toast.error(shipmentSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('period', false);
    }
  };

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка отгрузки...</div>;
  }
  if (error || !shipment) {
    return <div className="p-8 text-center text-destructive">Ошибка загрузки отгрузки</div>;
  }

  const presentation = getShipmentStatusPresentation(shipment.status);
  const projectName = shipment.project_name ?? project?.name;
  const printUrl = shipmentsService.getPrintUrl(projectId, numericShipmentId);
  const canModifyPositions = isShipmentMutableStatus(shipment.status);
  const selectedContactName =
    shipment.contact_client_name ??
    clients?.find((client) => client.id === shipment.contact_client_id)?.name ??
    (shipment.contact_client_id
      ? `Клиент #${shipment.contact_client_id}`
      : undefined);
  const equipmentBookings = bookingsPage?.items ?? [];
  const equipmentTotal = bookingsPage?.total ?? shipment.bookings.length;
  const hasActiveEquipmentQuery = activeEquipmentQuery !== undefined;

  return (
    <div className="h-full flex flex-col space-y-4 overflow-hidden">
      <div className="flex flex-col gap-2 shrink-0">
        <div
          className="flex flex-col gap-2 rounded-lg border border-border border-l-4 border-l-muted-foreground bg-muted p-3"
          data-testid="shipment-header-panel"
        >
        <Button
          variant="ghost"
          size="sm"
          className="w-fit -ml-2 text-muted-foreground h-6 text-xs"
          data-testid="shipment-back"
          onClick={() => navigate(`/projects/${projectId}`)}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
        </Button>
        <PageHeader
          titleText={shipment.name}
          title={
            <InlineEditableText
              value={shipment.name}
              onSave={handleSaveName}
              label="Название отгрузки"
              required
              requiredMessage="Введите название отгрузки"
              onInvalid={(message) => toast.error(message)}
              disabled={isSaving('name')}
              displayClassName="block max-w-full truncate text-xl font-semibold tracking-tight text-foreground"
              inputClassName="h-8 w-[320px] max-w-full text-lg font-semibold"
              testId="shipment-name"
              savingTestId="shipment-name-saving"
            />
          }
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs @5xl:px-3"
                aria-label="Печать отгрузки"
                data-testid="print-shipment"
                onClick={() => window.open(printUrl, '_blank')}
              >
                <Printer className="h-3 w-3 @5xl:mr-1" />
                <span className="hidden @5xl:inline">Печать</span>
              </Button>
              {(isShipmentMutableStatus(shipment.status) ||
                shipment.status === ShipmentStatus.COMPLETED) && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs @5xl:px-3"
                  data-testid="acceptance-open"
                  onClick={() =>
                    navigate(`/projects/${projectId}/shipments/${numericShipmentId}/acceptance`)
                  }
                >
                  <Check className="mr-1 h-3 w-3" /> Принять
                </Button>
              )}
              {canModifyPositions && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs @5xl:px-3"
                  aria-label="Отменить отгрузку"
                  data-testid="cancel-shipment-open"
                  onClick={() => setIsCancelShipmentOpen(true)}
                  disabled={savingFields.size > 0}
                >
                  <Ban className="h-3 w-3 @5xl:mr-1" />
                  <span className="hidden @5xl:inline">Отменить</span>
                </Button>
              )}
              {canModifyPositions && (
                <Button
                  size="sm"
                  className="h-7 px-2 text-xs @5xl:px-3"
                  data-testid="add-equipment-open"
                  onClick={() =>
                    navigate(`/projects/${projectId}/shipments/${numericShipmentId}/add-equipment`)
                  }
                >
                  <Plus className="mr-1 h-3 w-3" /> Добавить
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs text-destructive @5xl:px-3"
                aria-label="Удалить отгрузку"
                data-testid="delete-shipment-open"
                onClick={() => setIsDeleteShipmentOpen(true)}
                disabled={savingFields.size > 0}
              >
                <Trash2 className="h-3 w-3 @5xl:mr-1" />
                <span className="hidden @5xl:inline">Удалить</span>
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <User className="h-3 w-3 shrink-0" aria-hidden="true" />
            Проект:{' '}
            <span className="font-medium text-foreground">{projectName ?? '—'}</span>
          </span>
          <span className="flex items-center gap-1.5">
            Контакт:{' '}
            <ClientCombobox
              open={contactOpen}
              onOpenChange={setContactOpen}
              clients={clients}
              selectedId={shipment.contact_client_id}
              selectedName={selectedContactName}
              onSelect={(client) => void handleSelectContact(client)}
              loading={isClientsLoading}
              error={Boolean(clientsError)}
              disabled={isSaving('contact')}
              triggerLabel="Контактное лицо"
              placeholder="—"
              testId="shipment-contact"
            />
          </span>
          <span className="flex items-baseline gap-1">
            Период:{' '}
            <InlinePeriodPicker
              label="Период отгрузки"
              start={shipment.start_date}
              end={shipment.end_date}
              onSave={handleSavePeriod}
              validate={validateShipmentHeaderPeriod}
              disabled={isSaving('period') || !canModifyPositions}
              testId="shipment-period"
              triggerClassName="font-medium text-foreground"
              savingTestId="shipment-period-saving"
            >
              {formatPeriod(shipment.start_date, shipment.end_date)}
            </InlinePeriodPicker>
          </span>
          <StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge>
        </div>
        </div>
        <InlineEditableText
          value={shipment.description ?? ''}
          onSave={handleSaveDescription}
          label="Описание"
          placeholder="Описание отгрузки"
          emptyText="Добавить описание"
          multiline
          disabled={isSaving('description')}
          displayClassName="block w-full max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
          inputClassName="min-h-[60px] max-w-3xl text-xs"
          testId="shipment-description"
          savingTestId="shipment-description-saving"
        />
        <InlineEditableText
          value={shipment.notes ?? ''}
          onSave={handleSaveNotes}
          label="Заметки"
          placeholder="Заметки отгрузки"
          emptyText="Добавить заметки"
          multiline
          disabled={isSaving('notes')}
          displayClassName="block w-full max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
          inputClassName="min-h-[60px] max-w-3xl text-xs"
          testId="shipment-notes"
          savingTestId="shipment-notes-saving"
        />
      </div>

      <div className="bg-card border rounded-md shadow-sm flex-1 flex flex-col min-h-[300px] overflow-hidden">
        <div
          className="p-2 border-b flex flex-wrap items-center gap-2 shrink-0 bg-muted/20"
          data-testid="shipment-equipment-header"
        >
          <h2 className="text-sm font-semibold flex items-center gap-2 shrink-0">
            Оборудование
            <span
              className="bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full text-[0.625rem]"
              data-testid="shipment-equipment-count"
            >
              {equipmentTotal}
            </span>
          </h2>
          <div className="relative w-full min-w-[220px] max-w-[840px] flex-1">
            <Search
              aria-hidden="true"
              className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground"
            />
            <label htmlFor="shipment-equipment-search" className="sr-only">
              Поиск оборудования в отгрузке
            </label>
            <Input
              id="shipment-equipment-search"
              data-testid="shipment-equipment-search"
              name="query"
              type="text"
              placeholder="Поиск: название, описание, штрих-код, S/N"
              className="h-7 pl-7 pr-7 text-xs"
              value={equipmentSearch}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={handleEquipmentSearchChange}
            />
            {equipmentSearch && (
              <button
                type="button"
                aria-label="Очистить поиск"
                data-testid="shipment-equipment-search-clear"
                className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={handleClearEquipmentSearch}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
          {trimmedEquipmentSearch.length > 0 &&
            trimmedEquipmentSearch.length < EQUIPMENT_SEARCH_MIN_LENGTH && (
              <span
                data-testid="shipment-equipment-search-hint"
                className="text-[0.625rem] text-muted-foreground"
              >
                Минимум 3 символа
              </span>
            )}
          {isBookingsFetching && bookingsPage && (
            <span
              role="status"
              data-testid="shipment-equipment-refreshing"
              className="inline-flex items-center gap-1 text-[0.625rem] text-muted-foreground"
            >
              <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              Загрузка...
            </span>
          )}
        </div>
        <div className="flex-1 overflow-auto">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="h-8">
                <TableHead className="h-8 py-0">Оборудование</TableHead>
                <TableHead className="h-8 py-0">Категория</TableHead>
                <TableHead className="h-8 py-0 w-[220px]">Период</TableHead>
                <TableHead className="h-8 py-0 w-[180px]">Статус позиции</TableHead>
                <TableHead className="h-8 py-0 w-[80px] text-center">Кол-во</TableHead>
                <TableHead
                  className="h-8 w-10 px-0 py-0"
                  aria-label="Удаление позиции"
                />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isBookingsLoading && !bookingsPage ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="h-24 text-center text-muted-foreground"
                    data-testid="shipment-equipment-loading"
                  >
                    Загрузка оборудования...
                  </TableCell>
                </TableRow>
              ) : bookingsError ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="h-24 text-center text-destructive"
                    data-testid="shipment-equipment-error"
                  >
                    Ошибка загрузки оборудования
                  </TableCell>
                </TableRow>
              ) : equipmentBookings.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="h-24 text-center text-muted-foreground"
                    data-testid="shipment-equipment-empty"
                  >
                    {hasActiveEquipmentQuery ? 'Ничего не найдено' : 'Нет оборудования'}
                  </TableCell>
                </TableRow>
              ) : (
                equipmentBookings.map((booking) => {
                  const positionStatus = getPositionStatus(
                    shipment.status,
                    booking.booking_status,
                    booking.actual_return_date,
                  );
                  const closedPositionStatus = isClosedBookingStatus(
                    booking.booking_status,
                  );
                  const canEditPositionDates =
                    canModifyPositions &&
                    !booking.actual_return_date &&
                    !closedPositionStatus;
                  const positionPeriodDisabledReason = !canModifyPositions
                    ? POSITION_PERIOD_ERRORS.closedShipment
                    : booking.actual_return_date
                      ? POSITION_PERIOD_ERRORS.acceptedPosition
                      : closedPositionStatus
                        ? POSITION_PERIOD_ERRORS.closedPosition
                        : undefined;
                  return (
                    <TableRow key={booking.id} className="h-8">
                      <TableCell className="py-1 font-medium">
                        <div className="flex flex-col">
                          <Link
                            to={`/equipment/${booking.equipment_id}`}
                            className="hover:underline text-foreground hover:text-primary transition-colors"
                          >
                            {booking.equipment_name || `Item #${booking.equipment_id}`}
                          </Link>
                          <span className="text-[0.625rem] text-muted-foreground font-mono">
                            {booking.barcode}
                          </span>
                          {booking.serial_number && (
                            <span className="text-[0.625rem] text-muted-foreground font-mono">
                              S/N {booking.serial_number}
                            </span>
                          )}
                          {booking.equipment_description && (
                            <span
                              className="line-clamp-2 text-[0.625rem] text-muted-foreground"
                              title={booking.equipment_description}
                            >
                              {booking.equipment_description}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="py-1 text-muted-foreground text-[0.625rem]">
                        {booking.category_name || '-'}
                      </TableCell>
                      <TableCell
                        className={`py-1 ${booking.has_different_dates ? 'text-warning font-medium' : ''}`}
                      >
                        <InlinePeriodPicker
                          label={`Период позиции ${booking.equipment_name || `#${booking.id}`}`}
                          start={booking.start_date}
                          end={booking.end_date}
                          onSave={(start, end) =>
                            handleSavePositionPeriod(booking, start, end)
                          }
                          validate={validatePositionPeriod}
                          disabled={!canEditPositionDates || isSaving('position')}
                          title={positionPeriodDisabledReason}
                          testId={`position-period-${booking.id}`}
                          savingTestId={`position-period-saving-${booking.id}`}
                        >
                          {formatPeriod(booking.start_date, booking.end_date)}
                        </InlinePeriodPicker>
                      </TableCell>
                      <TableCell className="py-1">
                        <StatusBadge tone={positionStatus.tone}>
                          {positionStatus.label}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="py-1 text-center font-mono text-[0.625rem]">
                        {booking.quantity}
                      </TableCell>
                      <TableCell className="w-10 px-1 py-1 text-center">
                        {canModifyPositions && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-destructive"
                            aria-label={`Удалить позицию ${booking.equipment_name || booking.id}`}
                            title={`Удалить позицию ${booking.equipment_name || booking.id}`}
                            data-testid={`delete-position-${booking.id}`}
                            disabled={isSaving('position')}
                            onClick={() => setPositionToDelete(booking)}
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
        <PaginationControls
          currentPage={equipmentPage}
          totalPages={Math.max(1, bookingsPage?.pages ?? 1)}
          pageSize={equipmentPageSize}
          totalItems={equipmentTotal}
          onPageChange={setEquipmentPage}
          onPageSizeChange={(size) => {
            setEquipmentPageSize(size);
            setEquipmentPage(1);
          }}
          disabled={isBookingsLoading || isBookingsFetching}
        />
      </div>

      <Dialog open={isConflictsOpen} onOpenChange={setIsConflictsOpen}>
        <DialogContent className="sm:max-w-[560px]" data-testid="date-conflicts-dialog">
          <DialogHeader>
            <DialogTitle>Конфликты дат</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <p className="text-muted-foreground">
              Период отгрузки обновлён. Следующие позиции сохранены с прежними
              датами, потому что оборудование недоступно на запрошенный период:
            </p>
            <ul className="space-y-2">
              {dateConflicts.map((conflict) => {
                const booking = shipment.bookings.find(
                  (item) => item.id === conflict.booking_id,
                );
                return (
                  <li
                    key={conflict.booking_id}
                    data-testid={`date-conflict-${conflict.booking_id}`}
                    className="rounded-md border p-2"
                  >
                    <div className="font-medium">
                      {booking?.equipment_name || `Оборудование #${conflict.equipment_id}`}
                    </div>
                    <div>
                      Текущий период:{' '}
                      {formatConflictPeriod(
                        conflict.current_start_date,
                        conflict.current_end_date,
                      )}
                    </div>
                    <div>
                      Запрошенный период:{' '}
                      {formatConflictPeriod(
                        conflict.requested_start_date,
                        conflict.requested_end_date,
                      )}
                    </div>
                    <div className="text-muted-foreground">
                      {formatConflictReason(conflict.reason)}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
          <DialogFooter>
            <Button onClick={() => setIsConflictsOpen(false)}>Понятно</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isCancelShipmentOpen}
        onOpenChange={(open) => {
          if (cancelShipmentMutation.isPending) return;
          setIsCancelShipmentOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-[460px]" data-testid="cancel-shipment-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Ban className="h-4 w-4" /> Отменить отгрузку?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Отгрузка «{shipment.name}» получит статус «Отменен». Позиции
              останутся в истории, дальнейшее автоматическое изменение статуса
              по датам и возвратам для неё отключается.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setIsCancelShipmentOpen(false)}
              disabled={cancelShipmentMutation.isPending}
            >
              Назад
            </Button>
            <Button
              variant="destructive"
              data-testid="confirm-cancel-shipment"
              onClick={() => cancelShipmentMutation.mutate()}
              disabled={cancelShipmentMutation.isPending || savingFields.size > 0}
            >
              {cancelShipmentMutation.isPending ? 'Отмена...' : 'Отменить отгрузку'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isDeleteShipmentOpen}
        onOpenChange={(open) => {
          if (deleteShipmentMutation.isPending) return;
          setIsDeleteShipmentOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-[460px]" data-testid="delete-shipment-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-4 w-4" /> Удалить отгрузку?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Отгрузка «{shipment.name}» и все её позиции будут скрыты. Удалить
              можно отгрузку в любом статусе, включая завершённую и отменённую.
              Проект и другие отгрузки останутся без изменений.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setIsDeleteShipmentOpen(false)}
              disabled={deleteShipmentMutation.isPending}
            >
              Отмена
            </Button>
            <Button
              variant="destructive"
              data-testid="confirm-delete-shipment"
              onClick={() => deleteShipmentMutation.mutate()}
              disabled={deleteShipmentMutation.isPending || savingFields.size > 0}
            >
              {deleteShipmentMutation.isPending ? 'Удаление...' : 'Удалить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={positionToDelete !== null}
        onOpenChange={(open) => {
          if (deletePositionMutation.isPending) return;
          if (!open) setPositionToDelete(null);
        }}
      >
        <DialogContent className="sm:max-w-[460px]" data-testid="delete-position-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-4 w-4" /> Удалить позицию?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Позиция «
              {positionToDelete?.equipment_name ||
                (positionToDelete ? `#${positionToDelete.equipment_id}` : '')}
              » будет удалена из отгрузки. Оборудование будет освобождено только
              для позиций в статусах «Активно» или «Просрочено»; документы
              сохранятся.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPositionToDelete(null)}
              disabled={deletePositionMutation.isPending}
            >
              Отмена
            </Button>
            <Button
              variant="destructive"
              data-testid="confirm-delete-position"
              onClick={() => {
                if (positionToDelete) {
                  deletePositionMutation.mutate(positionToDelete);
                }
              }}
              disabled={
                deletePositionMutation.isPending || savingFields.size > 0
              }
            >
              {deletePositionMutation.isPending ? 'Удаление...' : 'Удалить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
