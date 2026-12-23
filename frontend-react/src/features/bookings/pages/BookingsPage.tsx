import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { bookingsService, BookingStatus, PaymentStatus } from '../../../services/bookings';
import { queryKeys } from '@/lib/queryKeys';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../../../components/ui/table';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../../components/ui/select';
import { Checkbox } from '../../../components/ui/checkbox';
import {
  BookingPaymentStatusBadge,
  BookingStatusBadge,
} from '../components/BookingStatusBadge';
import {
  bookingStatusPresentation,
  paymentStatusPresentation,
} from '../utils/statusPresentation';
import { Search, X, Calendar as CalendarIcon } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { DATE_TIME_FORMAT } from '../../../lib/date-formats';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { PaginationControls } from '../../../components/ui/pagination-controls';

export default function BookingsPage() {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);

  // Filters
  const [clientSearch, setClientSearch] = useState('');
  const [equipmentSearch, setEquipmentSearch] = useState('');
  const [bookingStatus, setBookingStatus] = useState<BookingStatus | 'all'>('all');
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus | 'all'>('all');
  const [activeOnly, setActiveOnly] = useState(true);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: queryKeys.bookings.list({
      page,
      size,
      query: clientSearch,
      equipmentQuery: equipmentSearch,
      bookingStatus,
      paymentStatus,
      activeOnly,
      startDate,
      endDate,
    }),
    queryFn: () => bookingsService.getPaginated({
      page,
      size,
      query: clientSearch || undefined,
      equipment_query: equipmentSearch || undefined,
      booking_status: bookingStatus === 'all' ? undefined : bookingStatus,
      payment_status: paymentStatus === 'all' ? undefined : paymentStatus,
      active_only: activeOnly,
      start_date: startDate || undefined,
      end_date: endDate || undefined,
    })
  });

  const handleResetFilters = () => {
    setClientSearch('');
    setEquipmentSearch('');
    setBookingStatus('all');
    setPaymentStatus('all');
    setActiveOnly(true);
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  return (
    <div className="h-full flex flex-col space-y-2">
      <div className="flex justify-between items-center px-1">
        <h1 className="text-xl font-bold tracking-tight">Бронирования</h1>
      </div>

      <div className="bg-card border rounded-md p-2 shadow-sm space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase text-muted-foreground">Фильтры</h2>
          <Button variant="ghost" size="sm" onClick={handleResetFilters} className="h-6 text-xs text-muted-foreground">
            <X className="mr-1 h-3 w-3" /> Сбросить
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="space-y-1">
            <div className="relative">
              <Search className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
              <Input
                type="search"
                name="client_search"
                aria-label="Поиск по клиенту"
                placeholder="Поиск клиента..."
                className="h-7 pl-7 text-xs"
                value={clientSearch}
                onChange={(e) => { setClientSearch(e.target.value); setPage(1); }}
                autoFocus
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="relative">
              <Search className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
              <Input
                type="search"
                name="equipment_search"
                aria-label="Поиск по оборудованию"
                placeholder="Поиск оборудования..."
                className="h-7 pl-7 text-xs"
                value={equipmentSearch}
                onChange={(e) => { setEquipmentSearch(e.target.value); setPage(1); }}
              />
            </div>
          </div>

          <div className="space-y-1">
             <Select
               value={bookingStatus}
               onValueChange={(val) => { setBookingStatus(val as BookingStatus | 'all'); setPage(1); }}
             >
               <SelectTrigger className="h-7 text-xs">
                 <SelectValue placeholder="Статус бронирования" />
               </SelectTrigger>
               <SelectContent>
                 <SelectItem value="all">Все статусы</SelectItem>
                 {Object.entries(bookingStatusPresentation).map(([key, val]) => (
                   <SelectItem key={key} value={key}>{val.label}</SelectItem>
                 ))}
               </SelectContent>
             </Select>
          </div>

          <div className="space-y-1">
             <Select
               value={paymentStatus}
               onValueChange={(val) => { setPaymentStatus(val as PaymentStatus | 'all'); setPage(1); }}
             >
               <SelectTrigger className="h-7 text-xs">
                 <SelectValue placeholder="Статус оплаты" />
               </SelectTrigger>
               <SelectContent>
                 <SelectItem value="all">Все статусы</SelectItem>
                 {Object.entries(paymentStatusPresentation).map(([key, val]) => (
                   <SelectItem key={key} value={key}>{val.label}</SelectItem>
                 ))}
               </SelectContent>
             </Select>
          </div>

          <div className="space-y-1 lg:col-span-2">
            <DateTimeRangePicker
               date={{
                 from: startDate ? parseISO(startDate) : undefined,
                 to: endDate ? parseISO(endDate) : undefined
               }}
               setDate={(range) => {
                 setStartDate(range?.from ? range.from.toISOString() : '');
                 setEndDate(range?.to ? range.to.toISOString() : '');
                 setPage(1);
               }}
               className="h-7"
               placeholder="Период бронирования"
            />
          </div>

          <div className="flex items-center space-x-2 pt-1">
             <Checkbox
               id="active"
               checked={activeOnly}
               onCheckedChange={(checked) => { setActiveOnly(checked as boolean); setPage(1); }}
               className="h-4 w-4"
             />
             <label htmlFor="active" className="text-xs font-medium leading-none cursor-pointer">
               Только активные
             </label>
          </div>
        </div>
      </div>

      <div className="border rounded-md flex-1 overflow-auto bg-card">
        <Table className="text-xs">
          <TableHeader>
            <TableRow className="h-8">
              <TableHead className="h-8 py-0">Клиент</TableHead>
              <TableHead className="h-8 py-0">Оборудование</TableHead>
              <TableHead className="h-8 py-0">Период</TableHead>
              <TableHead className="h-8 py-0">Проект</TableHead>
              <TableHead className="h-8 py-0">Отгрузка</TableHead>
              <TableHead className="h-8 py-0">Контакт</TableHead>
              <TableHead className="h-8 py-0">Статус</TableHead>
              <TableHead className="h-8 py-0">Оплата</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={8} className="h-32">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <p className="text-sm font-medium text-destructive-subtle-foreground">
                      Не удалось загрузить бронирования
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Сервер не ответил. Проверьте подключение и повторите запрос.
                    </p>
                    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => refetch()}>
                      Повторить
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : isLoading ? (
               <TableRow><TableCell colSpan={8} className="h-24 text-center">Загрузка...</TableCell></TableRow>
            ) : data?.items.map((item) => (
              <TableRow key={item.id} className="h-8">
                <TableCell className="py-1 font-medium">
                  {item.client_name}
                </TableCell>
                <TableCell className="py-1">
                  <div className="flex flex-col">
                    <span className="truncate max-w-[200px]">{item.equipment_name}</span>
                    {item.quantity > 1 && <span className="text-[0.625rem] text-muted-foreground">x{item.quantity}</span>}
                  </div>
                </TableCell>
                <TableCell className="py-1">
                  <div className="flex flex-col text-[0.625rem]">
                     <span className="flex items-center gap-1">
                       <CalendarIcon className="h-3 w-3 text-muted-foreground" />
                       {format(parseISO(item.start_date), DATE_TIME_FORMAT)} - {format(parseISO(item.end_date), DATE_TIME_FORMAT)}
                     </span>
                  </div>
                </TableCell>
                <TableCell className="py-1">
                  <Link
                    to={`/projects/${item.project_id}`}
                    className="text-primary hover:underline underline-offset-4 truncate max-w-[150px] block"
                  >
                    {item.project_name?.trim() ? item.project_name : `Проект #${item.project_id}`}
                  </Link>
                </TableCell>
                <TableCell className="py-1">
                  <Link
                    to={`/projects/${item.project_id}/shipments/${item.shipment_id}`}
                    className="text-primary hover:underline underline-offset-4 truncate max-w-[150px] block"
                  >
                    {item.shipment_name?.trim() ? item.shipment_name : `Отгрузка #${item.shipment_id}`}
                  </Link>
                </TableCell>
                <TableCell className="py-1 text-[0.625rem] text-muted-foreground">
                  {item.contact_client_name?.trim() ? item.contact_client_name : '—'}
                </TableCell>
                <TableCell className="py-1">
                  <BookingStatusBadge status={item.booking_status} />
                </TableCell>
                <TableCell className="py-1">
                   <BookingPaymentStatusBadge status={item.payment_status} />
                </TableCell>
              </TableRow>
            ))}
            {!isLoading && data?.items.length === 0 && (
              <TableRow><TableCell colSpan={8} className="h-24 text-center">Бронирования не найдены</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {!error && (
        <PaginationControls
          currentPage={page}
          totalPages={data?.pages || 1}
          pageSize={size}
          totalItems={data?.total || 0}
          onPageChange={setPage}
          onPageSizeChange={(s) => { setSize(s); setPage(1); }}
          disabled={isLoading}
        />
      )}
    </div>
  );
}
