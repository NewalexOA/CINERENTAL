import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Edit,
  Plus,
  Printer,
  User,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { Textarea } from '../../../components/ui/textarea';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { format, isSameMinute, isValid, parseISO } from 'date-fns';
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
import { clientsService } from '../../../services/clients';
import { projectsService } from '../../../services/projects';
import { shipmentsService } from '../../../services/shipments';
import { ClientStatus } from '../../../types/client';
import { ShipmentStatus } from '../../../types/project';
import { ShipmentDateConflict, ShipmentUpdate } from '../../../types/shipment';
import { comparePrintOrder } from '../utils/bookingOrder';
import { formatPeriod } from '../utils/addEquipmentSummary';
import { DATE_TIME_FORMAT } from '../../../lib/date-formats';
import { getPositionStatus } from '../utils/positionStatus';
import { getShipmentStatusPresentation } from '../utils/statusPresentation';

function sameShipmentPeriod(
  startA: string | null,
  endA: string | null,
  startB: string | null,
  endB: string | null,
): boolean {
  if (!startA || !endA || !startB || !endB) {
    return startA === startB && endA === endB;
  }
  try {
    return (
      isSameMinute(parseISO(startA), parseISO(startB)) &&
      isSameMinute(parseISO(endA), parseISO(endB))
    );
  } catch {
    return false;
  }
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

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [editFormDirty, setEditFormDirty] = useState(false);
  const [dateConflicts, setDateConflicts] = useState<ShipmentDateConflict[]>([]);
  const [isConflictsOpen, setIsConflictsOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    description: '',
    notes: '',
    contact_client_id: '',
    status: ShipmentStatus.DRAFT,
    start_date: null as string | null,
    end_date: null as string | null,
  });

  const {
    data: shipment,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['shipment', projectId, numericShipmentId],
    queryFn: () => shipmentsService.getById(projectId, numericShipmentId),
    enabled: isValidIds,
  });

  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  const {
    data: clients,
    isLoading: isClientsLoading,
    error: clientsError,
  } = useQuery({
    queryKey: ['clients', 'active'],
    queryFn: async () => {
      const all = await clientsService.getAll();
      return all.filter((client) => client.status === ClientStatus.ACTIVE);
    },
    enabled: isEditOpen,
  });

  const contactOptions = useMemo(() => {
    const options = (clients ?? []).map((client) => ({
      id: client.id,
      name: client.name,
    }));
    if (
      shipment &&
      shipment.contact_client_id &&
      !options.some((client) => client.id === shipment.contact_client_id)
    ) {
      options.unshift({
        id: shipment.contact_client_id,
        name:
          shipment.contact_client_name ||
          `Клиент #${shipment.contact_client_id}`,
      });
    }
    return options;
  }, [clients, shipment]);

  const statusOptions = useMemo(
    () =>
      Object.values(ShipmentStatus).map((value) => ({
        value,
        label: getShipmentStatusPresentation(value).label,
      })),
    [],
  );

  useEffect(() => {
    if (!shipment) return;
    // Never overwrite unsaved edits while the dialog is open.
    if (isEditOpen && editFormDirty) return;
    setEditForm({
      name: shipment.name,
      description: shipment.description ?? '',
      notes: shipment.notes ?? '',
      contact_client_id: shipment.contact_client_id
        ? String(shipment.contact_client_id)
        : '',
      status: shipment.status,
      start_date: shipment.start_date,
      end_date: shipment.end_date,
    });
    if (!isEditOpen) setEditFormDirty(false);
  }, [shipment, isEditOpen, editFormDirty]);

  const sortedBookings = useMemo(
    () => [...(shipment?.bookings ?? [])].sort(comparePrintOrder),
    [shipment?.bookings],
  );

  const editPeriodDate = useMemo(
    () => ({
      from: editForm.start_date ? parseISO(editForm.start_date) : undefined,
      to: editForm.end_date ? parseISO(editForm.end_date) : undefined,
    }),
    [editForm.start_date, editForm.end_date],
  );

  const updateMutation = useMutation({
    mutationFn: (data: ShipmentUpdate) =>
      shipmentsService.update(projectId, numericShipmentId, data),
    onSuccess: async (updated) => {
      const equipmentIds = new Set<number>();
      for (const booking of updated.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      for (const booking of shipment?.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      queryClient.setQueryData(
        ['shipment', projectId, numericShipmentId],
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
      setIsEditOpen(false);

      const invalidations = [
        queryClient.invalidateQueries({
          queryKey: ['shipment', projectId, numericShipmentId],
        }),
        queryClient.invalidateQueries({
          queryKey: ['shipment-bookings', projectId, numericShipmentId],
        }),
        queryClient.invalidateQueries({
          queryKey: ['shipments', projectId],
        }),
        queryClient.invalidateQueries({ queryKey: ['project', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['bookings'] }),
        queryClient.invalidateQueries({ queryKey: ['client-projects'] }),
      ];
      for (const equipmentId of equipmentIds) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: ['equipment-bookings', equipmentId],
          }),
        );
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: ['equipment', equipmentId],
          }),
        );
      }
      await Promise.all(invalidations);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Ошибка обновления отгрузки');
      console.error(err);
    },
  });

  const handleEditSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!shipment || isSubmitting) return;
    if (!editForm.name.trim()) {
      toast.error('Введите название отгрузки');
      return;
    }
    if (!editForm.contact_client_id) {
      toast.error('Выберите контактное лицо');
      return;
    }

    const trimmedName = editForm.name.trim();
    const payload: ShipmentUpdate = {};
    if (trimmedName !== shipment.name) {
      payload.name = trimmedName;
    }
    if (editForm.description !== (shipment.description ?? '')) {
      payload.description = editForm.description;
    }
    if (editForm.notes !== (shipment.notes ?? '')) {
      payload.notes = editForm.notes;
    }
    if (Number(editForm.contact_client_id) !== shipment.contact_client_id) {
      payload.contact_client_id = Number(editForm.contact_client_id);
    }
    if (editForm.status !== shipment.status) {
      payload.status = editForm.status;
    }
    const periodChanged = !sameShipmentPeriod(
      editForm.start_date,
      editForm.end_date,
      shipment.start_date,
      shipment.end_date,
    );
    if (periodChanged) {
      if (!editForm.start_date || !editForm.end_date) {
        toast.error('Укажите обе даты периода отгрузки');
        return;
      }
      if (parseISO(editForm.end_date) <= parseISO(editForm.start_date)) {
        toast.error('Дата окончания должна быть позже даты начала');
        return;
      }
      payload.start_date = editForm.start_date;
      payload.end_date = editForm.end_date;
    }

    if (Object.keys(payload).length === 0) {
      setIsEditOpen(false);
      setEditFormDirty(false);
      return;
    }

    setIsSubmitting(true);
    try {
      await updateMutation.mutateAsync(payload);
    } catch {
      // onError shows the toast; keep the dialog open with the failed payload.
    } finally {
      setIsSubmitting(false);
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
  const printUrl = `/api/v1/projects/${projectId}/shipments/${numericShipmentId}/print`;

  return (
    <div className="h-full flex flex-col space-y-4 overflow-hidden">
      <div className="flex flex-col gap-2 shrink-0">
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
          title={shipment.name}
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs @5xl:px-3"
                aria-label="Редактировать отгрузку"
                data-testid="edit-shipment-open"
                onClick={() => {
                  setEditForm({
                    name: shipment.name,
                    description: shipment.description ?? '',
                    notes: shipment.notes ?? '',
                    contact_client_id: shipment.contact_client_id
                      ? String(shipment.contact_client_id)
                      : '',
                    status: shipment.status,
                    start_date: shipment.start_date,
                    end_date: shipment.end_date,
                  });
                  setEditFormDirty(false);
                  setIsEditOpen(true);
                }}
              >
                <Edit className="h-3 w-3 @5xl:mr-1" />
                <span className="hidden @5xl:inline">Редактировать</span>
              </Button>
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
              {(shipment.status === ShipmentStatus.ACTIVE ||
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
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <User className="h-3 w-3 shrink-0" aria-hidden="true" />
            Проект:{' '}
            <span className="font-medium text-foreground">{projectName ?? '—'}</span>
          </span>
          <span>
            Контакт:{' '}
            <span className="font-medium text-foreground">
              {shipment.contact_client_name || '—'}
            </span>
          </span>
          <span>
            Период:{' '}
            <span className="font-medium text-foreground">
              {formatPeriod(shipment.start_date, shipment.end_date)}
            </span>
          </span>
          <StatusBadge tone={presentation.tone}>{presentation.label}</StatusBadge>
        </div>
        {shipment.description && (
          <p
            className="max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
            data-testid="shipment-description"
          >
            {shipment.description}
          </p>
        )}
        {shipment.notes && (
          <p
            className="max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
            data-testid="shipment-notes"
          >
            Заметки: {shipment.notes}
          </p>
        )}
      </div>

      <div className="bg-card border rounded-md shadow-sm flex-1 flex flex-col min-h-[300px] overflow-hidden">
        <div className="p-2 border-b flex justify-between items-center shrink-0 bg-muted/20">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            Оборудование
            <span className="bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full text-[0.625rem]">
              {sortedBookings.length}
            </span>
          </h2>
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
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedBookings.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    Нет оборудования
                  </TableCell>
                </TableRow>
              ) : (
                sortedBookings.map((booking) => {
                  const positionStatus = getPositionStatus(
                    shipment.status,
                    booking.booking_status,
                    booking.actual_return_date,
                  );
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
                        </div>
                      </TableCell>
                      <TableCell className="py-1 text-muted-foreground text-[0.625rem]">
                        {booking.category_name || '-'}
                      </TableCell>
                      <TableCell
                        className={`py-1 ${booking.has_different_dates ? 'text-warning font-medium' : ''}`}
                      >
                        {formatPeriod(booking.start_date, booking.end_date)}
                      </TableCell>
                      <TableCell className="py-1">
                        <StatusBadge tone={positionStatus.tone}>
                          {positionStatus.label}
                        </StatusBadge>
                      </TableCell>
                      <TableCell className="py-1 text-center font-mono text-[0.625rem]">
                        {booking.quantity}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <Dialog
        open={isEditOpen}
        onOpenChange={(open) => {
          if (isSubmitting) return;
          setIsEditOpen(open);
          if (!open) setEditFormDirty(false);
        }}
      >
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Редактировать отгрузку</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-name">Название отгрузки</Label>
              <Input
                id="edit-shipment-name"
                value={editForm.name}
                onChange={(event) => {
                  setEditForm({ ...editForm, name: event.target.value });
                  setEditFormDirty(true);
                }}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-contact">Контактное лицо</Label>
              <Select
                value={editForm.contact_client_id}
                onValueChange={(value) => {
                  setEditForm({ ...editForm, contact_client_id: value });
                  setEditFormDirty(true);
                }}
              >
                <SelectTrigger id="edit-shipment-contact">
                  <SelectValue placeholder="Выберите контактное лицо" />
                </SelectTrigger>
                <SelectContent>
                  {contactOptions.map((client) => (
                    <SelectItem key={client.id} value={String(client.id)}>
                      {client.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {isClientsLoading && (
                <p
                  className="text-[0.625rem] text-muted-foreground"
                  data-testid="clients-loading"
                >
                  Загрузка клиентов...
                </p>
              )}
              {clientsError && (
                <p
                  className="text-[0.625rem] text-destructive"
                  data-testid="clients-error"
                >
                  Не удалось загрузить список клиентов
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-status">Статус</Label>
              <Select
                value={editForm.status}
                onValueChange={(value) => {
                  setEditForm({
                    ...editForm,
                    status: value as ShipmentStatus,
                  });
                  setEditFormDirty(true);
                }}
              >
                <SelectTrigger id="edit-shipment-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {statusOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-period">Период отгрузки</Label>
              <DateTimeRangePicker
                id="edit-shipment-period"
                date={editPeriodDate}
                setDate={(range) => {
                  setEditForm({
                    ...editForm,
                    start_date: range?.from ? range.from.toISOString() : null,
                    end_date: range?.to ? range.to.toISOString() : null,
                  });
                  setEditFormDirty(true);
                }}
                disabled={isSubmitting}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-description">Описание</Label>
              <Textarea
                id="edit-shipment-description"
                value={editForm.description}
                onChange={(event) => {
                  setEditForm({ ...editForm, description: event.target.value });
                  setEditFormDirty(true);
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-shipment-notes">Заметки</Label>
              <Textarea
                id="edit-shipment-notes"
                value={editForm.notes}
                onChange={(event) => {
                  setEditForm({ ...editForm, notes: event.target.value });
                  setEditFormDirty(true);
                }}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIsEditOpen(false);
                  setEditFormDirty(false);
                }}
                disabled={isSubmitting}
              >
                Отмена
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Сохранение...' : 'Сохранить'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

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
    </div>
  );
}
