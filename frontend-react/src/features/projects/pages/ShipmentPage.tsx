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
import { ShipmentUpdate } from '../../../types/shipment';
import { comparePrintOrder } from '../utils/bookingOrder';
import { formatPeriod } from '../utils/addEquipmentSummary';
import { getPositionStatus } from '../utils/positionStatus';
import { getShipmentStatusPresentation } from '../utils/statusPresentation';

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
  const [editForm, setEditForm] = useState({
    name: '',
    description: '',
    notes: '',
    contact_client_id: '',
    status: ShipmentStatus.DRAFT,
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
    });
    if (!isEditOpen) setEditFormDirty(false);
  }, [shipment, isEditOpen, editFormDirty]);

  const sortedBookings = useMemo(
    () => [...(shipment?.bookings ?? [])].sort(comparePrintOrder),
    [shipment?.bookings],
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
      await queryClient.invalidateQueries({
        queryKey: ['shipment', projectId, numericShipmentId],
      });
      await queryClient.invalidateQueries({
        queryKey: ['shipment-bookings', projectId, numericShipmentId],
      });
      await queryClient.invalidateQueries({
        queryKey: ['shipments', projectId],
      });
      await queryClient.invalidateQueries({ queryKey: ['project', projectId] });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      await queryClient.invalidateQueries({ queryKey: ['bookings'] });
      await queryClient.invalidateQueries({ queryKey: ['client-projects'] });
      for (const equipmentId of equipmentIds) {
        await queryClient.invalidateQueries({
          queryKey: ['equipment-bookings', equipmentId],
        });
        await queryClient.invalidateQueries({
          queryKey: ['equipment', equipmentId],
        });
      }
      toast.success('Отгрузка обновлена', { duration: 2000 });
      setIsEditOpen(false);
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
    </div>
  );
}
