import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { equipmentService } from '../../../services/equipment';
import { categoriesService } from '../../../services/categories';
import { queryKeys } from '@/lib/queryKeys';
import { Button } from '../../../components/ui/button';
import { ArrowLeft, QrCode, Tag, DollarSign, Calendar, Save, Pencil, Trash2, Copy, RotateCw, Printer, Search, ChevronLeft, ChevronRight } from 'lucide-react';
import { Input } from '../../../components/ui/input';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { DateRange } from 'react-day-picker';
import { Textarea } from '../../../components/ui/textarea';
import { toast } from 'sonner';
import { useState, useEffect, useMemo } from 'react';
import { EquipmentFormDialog } from '../components/EquipmentFormDialog';
import { EquipmentDeleteDialog } from '../components/EquipmentDeleteDialog';
import { BarcodePrintDialog } from '../components/BarcodePrintDialog';
import { EquipmentCreate } from '../../../types/equipment';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../../../components/ui/table';
import { format, parseISO } from 'date-fns';
import { DATE_FORMAT } from '../../../lib/date-formats';
import { BookingStatus } from '../../../services/bookings';
import { EquipmentStatusBadge } from '../components/EquipmentStatusBadge';
import { BookingStatusBadge } from '../../bookings/components/BookingStatusBadge';

export default function EquipmentDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const equipmentId = Number(id);
  const [notes, setNotes] = useState('');
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isPrintOpen, setIsPrintOpen] = useState(false);

  const { data: equipment, isLoading, error } = useQuery({
    queryKey: queryKeys.equipment.detail(equipmentId),
    queryFn: () => equipmentService.getById(equipmentId),
    enabled: !!equipmentId
  });

  // Booking history filters
  const [bookingSearch, setBookingSearch] = useState('');
  const [bookingDateRange, setBookingDateRange] = useState<DateRange | undefined>();
  const [bookingPage, setBookingPage] = useState(1);
  const bookingsPerPage = 10;

  const {
    data: bookings,
    isLoading: bookingsLoading,
    error: bookingsError,
    refetch: refetchBookings,
  } = useQuery({
    queryKey: queryKeys.equipment.history(equipmentId),
    queryFn: () => equipmentService.getBookings(equipmentId),
    enabled: !!equipmentId
  });

  const { data: categories } = useQuery({
    queryKey: queryKeys.categories.all(),
    queryFn: categoriesService.getAll
  });

  // Initialize notes when equipment data loads
  useEffect(() => {
    if (equipment?.notes) {
      setNotes(equipment.notes);
    }
  }, [equipment]);

  const updateNotesMutation = useMutation({
    mutationFn: (notes: string) => equipmentService.updateNotes(equipmentId, notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.detail(equipmentId) });
      toast.success('Заметки сохранены');
    },
    onError: () => {
      toast.error('Ошибка при сохранении заметок');
    }
  });

  const handleSaveNotes = () => {
    updateNotesMutation.mutate(notes);
  };

  const updateMutation = useMutation({
    mutationFn: (data: EquipmentCreate) => equipmentService.update(equipmentId, { ...data, id: equipmentId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
      setIsEditOpen(false);
      toast.success('Оборудование обновлено');
    },
    onError: () => {
      toast.error('Ошибка при обновлении оборудования');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: () => equipmentService.delete(equipmentId),
    onSuccess: () => {
      toast.success('Оборудование удалено');
      navigate('/equipment');
    },
    onError: () => {
      toast.error('Ошибка при удалении (возможно есть активные бронирования)');
    }
  });

  const handleUpdate = async (data: EquipmentCreate) => {
    await updateMutation.mutateAsync(data);
  };

  const handleDelete = async () => {
    await deleteMutation.mutateAsync();
  };

  const regenerateBarcodeMutation = useMutation({
    mutationFn: () => equipmentService.regenerateBarcode(equipmentId),
    onSuccess: () => {
      // The old barcode lookup key can be cached in the scanner; clear all
      // equipment caches so neither detail nor barcode lookups stay stale.
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
      toast.success('Штрихкод регенерирован');
    },
    onError: () => {
      toast.error('Ошибка при регенерации штрихкода');
    }
  });

  const handleCopyBarcode = async () => {
    if (equipment?.barcode) {
      try {
        await navigator.clipboard.writeText(equipment.barcode);
        toast.success('Штрихкод скопирован в буфер обмена');
      } catch {
        toast.error('Ошибка при копировании штрихкода');
      }
    }
  };

  const handleRegenerateBarcode = () => {
    if (confirm('Вы уверены, что хотите регенерировать штрихкод? Старый штрихкод будет потерян.')) {
      regenerateBarcodeMutation.mutate();
    }
  };

  const handlePrintBarcode = () => {
    setIsPrintOpen(true);
  };

  const filteredBookings = useMemo(() => {
    if (!bookings) return [];
    const activeStatuses = [BookingStatus.ACTIVE, BookingStatus.CONFIRMED, BookingStatus.PENDING, BookingStatus.OVERDUE];
    const searchLower = bookingSearch.toLowerCase().trim();

    return [...bookings]
      .filter((b) => {
        if (searchLower) {
          const matchesProject = (b.project_name || '').toLowerCase().includes(searchLower);
          const matchesShipment = (b.shipment_name || '').toLowerCase().includes(searchLower);
          const matchesClient = (b.client_name || '').toLowerCase().includes(searchLower);
          const matchesContact = (b.contact_client_name || '').toLowerCase().includes(searchLower);
          if (!matchesProject && !matchesShipment && !matchesClient && !matchesContact) return false;
        }
        if (bookingDateRange?.from) {
          const bEnd = parseISO(b.end_date);
          if (bEnd < bookingDateRange.from) return false;
        }
        if (bookingDateRange?.to) {
          const bStart = parseISO(b.start_date);
          if (bStart > bookingDateRange.to) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aActive = activeStatuses.includes(a.booking_status as BookingStatus) ? 0 : 1;
        const bActive = activeStatuses.includes(b.booking_status as BookingStatus) ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return new Date(b.start_date).getTime() - new Date(a.start_date).getTime();
      });
  }, [bookings, bookingSearch, bookingDateRange]);

  const totalBookingPages = Math.max(1, Math.ceil(filteredBookings.length / bookingsPerPage));
  const paginatedBookings = filteredBookings.slice((bookingPage - 1) * bookingsPerPage, bookingPage * bookingsPerPage);

  // Reset page when filters change
  useEffect(() => { setBookingPage(1); }, [bookingSearch, bookingDateRange]);

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">Загрузка...</div>;
  if (error || !equipment) return <div className="p-8 text-center text-destructive">Оборудование не найдено</div>;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Button variant="ghost" size="sm" className="w-fit -ml-2 text-muted-foreground h-6 text-xs" onClick={() => navigate('/equipment')}>
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к списку
        </Button>
        <div className="flex items-start justify-between">
          <h1 className="text-2xl font-bold tracking-tight">{equipment.name}</h1>
          <div className="flex items-center gap-2">
            <EquipmentStatusBadge status={equipment.status} />
            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setIsEditOpen(true)}>
              <Pencil className="mr-1 h-3 w-3" /> Редактировать
            </Button>
            <Button variant="destructive" size="sm" className="h-7 text-xs" onClick={() => setIsDeleteOpen(true)}>
              <Trash2 className="mr-1 h-3 w-3" /> Удалить
            </Button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-card border rounded-md p-4 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-sm text-muted-foreground">Категория</span>
            <span className="font-medium flex items-center gap-1">
              <Tag className="h-3 w-3" /> {equipment.category_name || '-'}
            </span>
          </div>
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-sm text-muted-foreground">Штрихкод</span>
            <div className="flex items-center gap-2">
              <span className="font-mono flex items-center gap-1">
                <QrCode className="h-3 w-3" /> {equipment.barcode}
              </span>
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={handleCopyBarcode}
                  title="Копировать штрихкод"
                >
                  <Copy className="h-3 w-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={handleRegenerateBarcode}
                  disabled={regenerateBarcodeMutation.isPending}
                  title="Регенерировать штрихкод"
                >
                  <RotateCw className="h-3 w-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={handlePrintBarcode}
                  title="Печать штрихкода"
                >
                  <Printer className="h-3 w-3" />
                </Button>
              </div>
            </div>
          </div>
          {equipment.serial_number && (
            <div className="flex items-center justify-between border-b pb-2">
              <span className="text-sm text-muted-foreground">Серийный номер</span>
              <span className="font-mono">{equipment.serial_number}</span>
            </div>
          )}
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-sm text-muted-foreground">Стоимость замены</span>
            <span className="font-medium flex items-center gap-1">
              <DollarSign className="h-3 w-3" /> {equipment.replacement_cost} ₽
            </span>
          </div>
          {equipment.description && (
            <div className="pt-2">
              <h4 className="text-xs uppercase text-muted-foreground font-semibold mb-1">Описание</h4>
              <p className="text-sm">{equipment.description}</p>
            </div>
          )}
        </div>

        {/* Booking History */}
        <div className="bg-card border rounded-md shadow-sm flex flex-col">
          <div className="p-3 border-b space-y-2">
            <h3 className="font-semibold text-sm">История бронирований</h3>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={bookingSearch}
                  onChange={(e) => setBookingSearch(e.target.value)}
                  placeholder="Проект, отгрузка или контакт..."
                  className="h-7 pl-7 text-xs"
                />
              </div>
              <DateTimeRangePicker
                date={bookingDateRange}
                setDate={setBookingDateRange}
                placeholder="Фильтр по датам"
                className="h-7"
              />
            </div>
          </div>
          <div className="flex-1 overflow-auto max-h-[400px]">
            {bookingsLoading ? (
              <div className="p-4 text-center text-muted-foreground text-sm">Загрузка истории...</div>
            ) : bookingsError ? (
              <div className="p-4 text-center text-sm space-y-2">
                <p className="text-destructive">
                  Не удалось загрузить историю бронирований
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => refetchBookings()}
                >
                  Повторить
                </Button>
              </div>
            ) : paginatedBookings.length > 0 ? (
              <Table className="text-xs">
                <TableHeader>
                  <TableRow className="h-8">
                    <TableHead className="h-8 py-0">Проект</TableHead>
                    <TableHead className="h-8 py-0">Отгрузка</TableHead>
                    <TableHead className="h-8 py-0">Клиент</TableHead>
                    <TableHead className="h-8 py-0">Контакт</TableHead>
                    <TableHead className="h-8 py-0">Даты</TableHead>
                    <TableHead className="h-8 py-0">Статус</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedBookings.map((booking) => (
                    <TableRow key={booking.id} className="h-8 hover:bg-muted/50">
                      <TableCell className="py-1 font-medium">
                        <Link to={`/projects/${booking.project_id}`} className="hover:underline text-foreground hover:text-primary transition-colors">
                          {booking.project_name?.trim() ? booking.project_name : `Проект #${booking.project_id}`}
                        </Link>
                      </TableCell>
                      <TableCell className="py-1 font-medium">
                        <Link
                          to={`/projects/${booking.project_id}/shipments/${booking.shipment_id}`}
                          className="hover:underline text-foreground hover:text-primary transition-colors"
                        >
                          {booking.shipment_name?.trim() ? booking.shipment_name : `Отгрузка #${booking.shipment_id}`}
                        </Link>
                      </TableCell>
                      <TableCell className="py-1">
                        <Link to={`/clients/${booking.client_id}`} className="hover:underline text-muted-foreground hover:text-primary transition-colors text-[0.625rem]">
                          {booking.client_name}
                        </Link>
                      </TableCell>
                      <TableCell className="py-1 text-[0.625rem] text-muted-foreground">
                        {booking.contact_client_name?.trim() ? booking.contact_client_name : '—'}
                      </TableCell>
                      <TableCell className="py-1 text-[0.625rem] text-muted-foreground">
                        <div className="flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          {format(parseISO(booking.start_date), DATE_FORMAT)} - {format(parseISO(booking.end_date), DATE_FORMAT)}
                        </div>
                      </TableCell>
                      <TableCell className="py-1">
                        <BookingStatusBadge status={booking.booking_status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <div className="p-4 text-center text-muted-foreground text-sm">
                {bookings && bookings.length > 0 ? 'Ничего не найдено' : 'Нет истории бронирований'}
              </div>
            )}
          </div>
          {filteredBookings.length > bookingsPerPage && (
            <div className="p-2 border-t flex items-center justify-between text-xs text-muted-foreground">
              <span>Всего: {filteredBookings.length}</span>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon" className="h-6 w-6" disabled={bookingPage <= 1} onClick={() => setBookingPage(p => p - 1)}>
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <span>{bookingPage} / {totalBookingPages}</span>
                <Button variant="ghost" size="icon" className="h-6 w-6" disabled={bookingPage >= totalBookingPages} onClick={() => setBookingPage(p => p + 1)}>
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Notes Section */}
      <div className="bg-card border rounded-md shadow-sm p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-sm">Заметки</h3>
          <Button
            size="sm"
            className="h-7 text-xs"
            onClick={handleSaveNotes}
            disabled={updateNotesMutation.isPending}
          >
            <Save className="mr-1 h-3 w-3" />
            {updateNotesMutation.isPending ? 'Сохранение...' : 'Сохранить'}
          </Button>
        </div>
        <Textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Добавьте заметки об оборудовании..."
          className="min-h-[120px] text-sm"
        />
      </div>

      {/* Dialogs */}
      <EquipmentFormDialog
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
        equipment={equipment}
        categories={categories || []}
        onSubmit={handleUpdate}
        isLoading={updateMutation.isPending}
      />

      <EquipmentDeleteDialog
        open={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        onConfirm={handleDelete}
        isLoading={deleteMutation.isPending}
      />

      <BarcodePrintDialog
        open={isPrintOpen}
        onOpenChange={setIsPrintOpen}
        barcode={equipment?.barcode || ''}
        serialNumber={equipment?.serial_number}
      />
    </div>
  );
}
