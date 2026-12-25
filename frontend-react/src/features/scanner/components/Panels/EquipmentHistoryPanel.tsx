/**
 * Equipment History Panel - Right slide-over
 * Shows status timeline and booking history for equipment
 */

import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
import { motion } from 'framer-motion';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui/tabs';
import { EquipmentStatusBadge } from '@/features/equipment/components/EquipmentStatusBadge';
import { BookingStatusBadge } from '@/features/bookings/components/BookingStatusBadge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Calendar,
  Clock,
  ExternalLink,
  History,
  Loader2,
  Package,
  User,
} from 'lucide-react';
import {
  useEquipmentBookings,
  useEquipmentTimeline,
} from '../../api/equipmentApi';

interface EquipmentHistoryPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  equipmentId: number | null;
  equipmentName?: string;
}

export function EquipmentHistoryPanel({
  open,
  onOpenChange,
  equipmentId,
  equipmentName,
}: EquipmentHistoryPanelProps) {
  const {
    data: timeline = [],
    isLoading: timelineLoading,
    isError: timelineError,
    refetch: refetchTimeline,
  } = useEquipmentTimeline(equipmentId, {
    enabled: open && equipmentId != null && equipmentId > 0,
  });
  const {
    data: bookings = [],
    isLoading: bookingsLoading,
    isError: bookingsError,
    refetch: refetchBookings,
  } = useEquipmentBookings(equipmentId, {
    enabled: open && equipmentId != null && equipmentId > 0,
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>История оборудования</SheetTitle>
          <SheetDescription>
            {equipmentName ? (
              <span className="font-medium text-foreground">{equipmentName}</span>
            ) : (
              'Выберите оборудование для просмотра истории'
            )}
          </SheetDescription>
        </SheetHeader>

        {!equipmentId ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Package className="h-12 w-12 text-muted-foreground mb-3" />
            <p className="text-sm text-muted-foreground">
              Оборудование не выбрано
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Отсканируйте или выберите оборудование для просмотра истории
            </p>
          </div>
        ) : (
          <div className="mt-6">
            <Tabs defaultValue="timeline" className="w-full">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="timeline">Хронология статусов</TabsTrigger>
                <TabsTrigger value="bookings">История бронирований</TabsTrigger>
              </TabsList>

              {/* Status Timeline Tab */}
              <TabsContent value="timeline" className="space-y-4 mt-4">
                <ScrollArea className="h-[600px] pr-4">
                  {timelineLoading ? (
                    <div className="flex items-center justify-center py-12">
                      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                    </div>
                  ) : timelineError ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <p className="text-sm text-destructive-subtle-foreground">
                        Не удалось загрузить историю статусов
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-3 h-7 text-xs"
                        onClick={() => refetchTimeline()}
                      >
                        Повторить
                      </Button>
                    </div>
                  ) : timeline.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <History className="h-12 w-12 text-muted-foreground mb-3" />
                      <p className="text-sm text-muted-foreground">
                        История статусов отсутствует
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Изменения статуса будут отображаться здесь
                      </p>
                    </div>
                  ) : (
                    <div className="relative space-y-4">
                      {/* Vertical Timeline Line */}
                      <div className="absolute left-[15px] top-4 bottom-4 w-[2px] bg-border" />

                      {timeline.map((entry, index) => (
                        <motion.div
                          key={entry.id}
                          initial={{ opacity: 0, x: -20 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ delay: index * 0.1 }}
                          className="relative pl-10"
                        >
                          {/* Timeline Dot */}
                          <div className="absolute left-0 w-8 h-8 rounded-full bg-background border-2 border-primary flex items-center justify-center">
                            <div className="w-3 h-3 rounded-full bg-primary" />
                          </div>

                          {/* Timeline Content */}
                          <div className="bg-muted/50 rounded-lg p-4 space-y-2">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <EquipmentStatusBadge status={entry.status.toUpperCase()} />
                                {entry.previous_status && (
                                  <>
                                    <span className="text-xs text-muted-foreground">
                                      из
                                    </span>
                                    <EquipmentStatusBadge status={entry.previous_status.toUpperCase()} />
                                  </>
                                )}
                              </div>
                              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                <Clock className="h-3 w-3" />
                                {format(
                                  new Date(entry.changed_at),
                                  'd MMM yyyy, HH:mm',
                                  { locale: ru }
                                )}
                              </div>
                            </div>

                            {entry.changed_by && (
                              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                                <User className="h-3 w-3" />
                                Изменил: {entry.changed_by}
                              </div>
                            )}

                            {entry.notes && (
                              <p className="text-sm text-muted-foreground mt-2">
                                {entry.notes}
                              </p>
                            )}
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </TabsContent>

              {/* Booking History Tab */}
              <TabsContent value="bookings" className="space-y-4 mt-4">
                <ScrollArea className="h-[600px] pr-4">
                  {bookingsLoading ? (
                    <div className="flex items-center justify-center py-12">
                      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                    </div>
                  ) : bookingsError ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <p className="text-sm text-destructive-subtle-foreground">
                        Не удалось загрузить историю бронирований
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-3 h-7 text-xs"
                        onClick={() => refetchBookings()}
                      >
                        Повторить
                      </Button>
                    </div>
                  ) : bookings.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <Calendar className="h-12 w-12 text-muted-foreground mb-3" />
                      <p className="text-sm text-muted-foreground">
                        История бронирований отсутствует
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Бронирования этого оборудования будут отображаться здесь
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {bookings.map((booking, index) => (
                        <motion.div
                          key={booking.id}
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: index * 0.05 }}
                          className="bg-muted/50 rounded-lg p-4 space-y-3"
                        >
                          {/* Project Info */}
                          <div className="flex items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs text-muted-foreground">
                                  Проект:
                                </span>
                                <a
                                  href={`/projects/${booking.project_id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-medium text-primary hover:underline inline-flex items-center gap-1"
                                >
                                  {booking.project_name?.trim()
                                    ? booking.project_name
                                    : `Проект #${booking.project_id}`}
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs text-muted-foreground">
                                  Отгрузка:
                                </span>
                                <a
                                  href={`/projects/${booking.project_id}/shipments/${booking.shipment_id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-medium text-primary hover:underline inline-flex items-center gap-1"
                                >
                                  {booking.shipment_name?.trim()
                                    ? booking.shipment_name
                                    : `Отгрузка #${booking.shipment_id}`}
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              </div>
                              <p className="text-sm text-muted-foreground">
                                Клиент: {booking.client_name}
                              </p>
                              <p className="text-sm text-muted-foreground">
                                Контакт: {booking.contact_client_name?.trim()
                                  ? booking.contact_client_name
                                  : '—'}
                              </p>
                            </div>
                            <BookingStatusBadge status={booking.booking_status} />
                          </div>

                          {/* Dates */}
                          <div className="flex items-center gap-4 text-xs text-muted-foreground">
                            <div className="flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              <span>
                                {format(new Date(booking.start_date), 'd MMM yyyy', { locale: ru })}
                              </span>
                            </div>
                            <span>→</span>
                            <div className="flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              <span>
                                {format(new Date(booking.end_date), 'd MMM yyyy', { locale: ru })}
                              </span>
                            </div>
                          </div>
                        </motion.div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </TabsContent>
            </Tabs>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
