import { useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isSameMinute, parseISO } from 'date-fns';
import { ArrowLeft, Check, ChevronsUpDown, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { EquipmentPicker } from '../../equipment/components/EquipmentPicker';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Textarea } from '../../../components/ui/textarea';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../../components/ui/command';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { cn } from '../../../lib/utils';
import { queryKeys } from '@/lib/queryKeys';
import { equipmentService } from '../../../services/equipment';
import { clientsService } from '../../../services/clients';
import { projectsService } from '../../../services/projects';
import { shipmentsService } from '../../../services/shipments';
import { ClientStatus } from '../../../types/client';
import { Equipment } from '../../../types/equipment';
import { Project } from '../../../types/project';
import { ShipmentCreate } from '../../../types/shipment';

interface ShipmentCartItem extends Equipment {
  quantity: number;
  start_date: string | null;
  end_date: string | null;
}

function defaultShipmentName(project: Project): string {
  const nextNumber =
    project.next_shipment_number ??
    (project.shipments?.reduce((max, shipment) => Math.max(max, shipment.number), 0) ?? 0) + 1;
  return `Отгрузка №${nextNumber}`;
}

export default function NewShipmentPage() {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id);
  const navigate = useNavigate();

  const { data: project, isLoading, error } = useQuery({
    queryKey: queryKeys.project.detail(projectId),
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  }
  if (error || !project) {
    return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;
  }

  return <NewShipmentForm project={project} onBack={() => navigate(`/projects/${project.id}`)} />;
}

function NewShipmentForm({ project, onBack }: { project: Project; onBack: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const initialName = useMemo(() => defaultShipmentName(project), [project]);
  const [name, setName] = useState(initialName);
  const [nameTouched, setNameTouched] = useState(false);
  const [contactId, setContactId] = useState(String(project.client_id));
  const [contactTouched, setContactTouched] = useState(false);
  const [clientOpen, setClientOpen] = useState(false);
  const [period, setPeriod] = useState<{ start: string | null; end: string | null }>(() =>
    project.start_date && project.end_date
      ? { start: project.start_date, end: project.end_date }
      : { start: null, end: null },
  );
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<ShipmentCartItem[]>([]);
  const [isApplyingDates, setIsApplyingDates] = useState(false);
  const submitLockRef = useRef(false);

  const { data: clients } = useQuery({
    queryKey: queryKeys.clients.active(),
    queryFn: async () => {
      const all = await clientsService.getAll();
      return all.filter((client) => client.status === ClientStatus.ACTIVE);
    },
  });

  const selectedClient = useMemo(
    () => clients?.find((client) => String(client.id) === contactId),
    [clients, contactId],
  );
  const selectedClientName =
    selectedClient?.name ??
    (contactId === String(project.client_id) ? project.client_name : undefined);

  const addItem = (equipment: Equipment) => {
    const serialized = Boolean(equipment.serial_number);
    setItems((current) => {
      const existing = current.find((item) => item.id === equipment.id);
      if (existing) {
        if (serialized) return current;
        return current.map((item) =>
          item.id === equipment.id
            ? { ...item, quantity: Math.max(1, item.quantity + 1) }
            : item,
        );
      }
      return [
        ...current,
        {
          ...equipment,
          quantity: 1,
          start_date: period.start,
          end_date: period.end,
        },
      ];
    });
  };

  const removeItem = (equipmentId: number) => {
    setItems((current) => current.filter((item) => item.id !== equipmentId));
  };

  const updateQuantity = (equipmentId: number, quantity: number) => {
    if (quantity <= 0) {
      removeItem(equipmentId);
      return;
    }
    setItems((current) =>
      current.map((item) =>
        item.id === equipmentId
          ? { ...item, quantity: item.serial_number ? 1 : quantity }
          : item,
      ),
    );
  };

  const updateItemDates = (
    equipmentId: number,
    dates: { start: string | null; end: string | null },
  ) => {
    setItems((current) =>
      current.map((item) =>
        item.id === equipmentId
          ? { ...item, start_date: dates.start, end_date: dates.end }
          : item,
      ),
    );
  };

  const handlePeriodChange = (range: { from?: Date; to?: Date } | undefined) => {
    const from = range?.from ?? null;
    const to = range?.to ?? null;
    // A half-selected range is not a period: never copy it onto positions.
    if ((from === null) !== (to === null)) {
      return;
    }
    const next = {
      start: from ? from.toISOString() : null,
      end: to ? to.toISOString() : null,
    };
    const previous = period;
    setPeriod(next);
    setItems((current) =>
      current.map((item) => {
        const isDefaultPeriod =
          previous.start !== null &&
          previous.end !== null &&
          item.start_date !== null &&
          item.end_date !== null &&
          isSameMinute(parseISO(item.start_date), parseISO(previous.start)) &&
          isSameMinute(parseISO(item.end_date), parseISO(previous.end));
        const hasNoDates = item.start_date === null && item.end_date === null;
        if (isDefaultPeriod || hasNoDates) {
          return { ...item, start_date: next.start, end_date: next.end };
        }
        return item;
      }),
    );
  };

  const applyPeriodToAll = async () => {
    if (!period.start || !period.end) {
      toast.warning('Сначала выберите период отгрузки');
      return;
    }
    if (items.length === 0) return;

    setIsApplyingDates(true);
    let conflictsCount = 0;
    let failedCount = 0;
    for (const item of items) {
      try {
        const result = await equipmentService.checkAvailability(
          item.id,
          period.start,
          period.end,
        );
        if (result.is_available) {
          updateItemDates(item.id, { start: period.start, end: period.end });
        } else {
          conflictsCount++;
        }
      } catch (err) {
        console.error(err);
        failedCount++;
      }
    }
    setIsApplyingDates(false);

    if (conflictsCount > 0 || failedCount > 0) {
      const parts = [];
      if (conflictsCount > 0) parts.push(`недоступно позиций: ${conflictsCount}`);
      if (failedCount > 0) parts.push(`ошибок проверки: ${failedCount}`);
      toast.warning(`Даты применены не ко всем позициям (${parts.join(', ')})`);
    } else {
      toast.success('Даты применены ко всем позициям');
    }
  };

  const createShipmentMutation = useMutation({
    mutationFn: (data: ShipmentCreate) => shipmentsService.create(project.id, data),
    onSuccess: async (shipment) => {
      toast.success('Отгрузка создана');
      const equipmentIds = new Set<number>();
      for (const booking of shipment.bookings ?? []) {
        equipmentIds.add(booking.equipment_id);
      }
      for (const item of items) {
        equipmentIds.add(item.id);
      }
      const invalidations = [
        queryClient.invalidateQueries({
          queryKey: queryKeys.project.detail(project.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipments.list(project.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipment.detail(project.id, shipment.id),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.shipment.bookings(project.id, shipment.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
      ];
      for (const equipmentId of equipmentIds) {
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
      navigate(`/projects/${project.id}/shipments/${shipment.id}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Ошибка при создании отгрузки');
      console.error(err);
    },
    onSettled: () => {
      submitLockRef.current = false;
    },
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!project || submitLockRef.current || createShipmentMutation.isPending) return;
    if (nameTouched && !name.trim()) {
      toast.error('Введите название отгрузки');
      return;
    }
    if (!contactId) {
      toast.error('Выберите контактное лицо');
      return;
    }
    if (items.length === 0) {
      toast.error('Добавьте хотя бы одну позицию оборудования');
      return;
    }
    if ((period.start === null) !== (period.end === null)) {
      toast.error('Укажите обе даты периода отгрузки');
      return;
    }
    if (items.some((item) => !item.start_date || !item.end_date)) {
      toast.warning('У некоторых позиций не указаны даты бронирования');
      return;
    }
    if (period.start && period.end && parseISO(period.start) >= parseISO(period.end)) {
      toast.error('Дата окончания должна быть позже даты начала');
      return;
    }

    const payload: ShipmentCreate = {
      ...(nameTouched ? { name: name.trim() } : {}),
      ...(contactTouched ? { contact_client_id: Number(contactId) } : {}),
      start_date: period.start,
      end_date: period.end,
      description,
      notes,
      bookings: items.map((item) => ({
        equipment_id: item.id,
        start_date: item.start_date!,
        end_date: item.end_date!,
        quantity: item.quantity,
      })),
    };
    submitLockRef.current = true;
    createShipmentMutation.mutate(payload);
  };

  return (
    <div className="h-full flex flex-col md:flex-row gap-4 overflow-hidden">
      <div className="flex-1 flex flex-col gap-4 overflow-auto p-1">
        <div className="flex flex-col gap-2 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
            data-testid="new-shipment-back"
            onClick={onBack}
          >
            <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
          </Button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Новая отгрузка</h1>
            <div className="mt-1 text-sm text-muted-foreground">
              Проект: <span className="font-semibold text-foreground">{project.name}</span>
            </div>
          </div>
        </div>

        <div className="bg-card border rounded-lg p-4 shadow-sm">
          <h2 className="text-lg font-semibold mb-4">Детали отгрузки</h2>
          <form id="new-shipment-form" className="space-y-4" onSubmit={handleSubmit}>
            <div className="space-y-2">
              <Label htmlFor="shipment-name">Название отгрузки</Label>
              <Input
                id="shipment-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameTouched(true);
                }}
                placeholder="Например: Камера 1"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="shipment-contact">Контактное лицо</Label>
              <Popover open={clientOpen} onOpenChange={setClientOpen}>
                <PopoverTrigger asChild>
                  <Button
                    id="shipment-contact"
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={clientOpen}
                    className="w-full justify-between font-normal"
                  >
                    {selectedClientName ?? 'Поиск клиента...'}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Введите имя клиента..." />
                    <CommandList>
                      <CommandEmpty>Клиент не найден</CommandEmpty>
                      <CommandGroup>
                        {clients?.map((client) => (
                          <CommandItem
                            key={client.id}
                            value={`${client.id}-${client.name}`}
                            onSelect={() => {
                              setContactId(String(client.id));
                              setContactTouched(true);
                              setClientOpen(false);
                            }}
                          >
                            <Check
                              className={cn(
                                'mr-2 h-4 w-4',
                                contactId === String(client.id) ? 'opacity-100' : 'opacity-0',
                              )}
                            />
                            {client.name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-2">
              <Label>Период отгрузки</Label>
              <DateTimeRangePicker
                date={{
                  from: period.start ? parseISO(period.start) : undefined,
                  to: period.end ? parseISO(period.end) : undefined,
                }}
                setDate={handlePeriodChange}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="shipment-description">Описание</Label>
              <Textarea
                id="shipment-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="shipment-notes">Заметки</Label>
              <Textarea
                id="shipment-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>
          </form>
        </div>

        <div className="bg-card border rounded-lg p-4 shadow-sm flex-1 flex flex-col min-h-[300px]">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-lg font-semibold">Корзина ({items.length})</h2>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={applyPeriodToAll}
                disabled={isApplyingDates}
              >
                {isApplyingDates ? 'Проверка...' : 'Применить даты ко всем'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setItems([])}
                className="text-destructive"
              >
                Очистить
              </Button>
            </div>
          </div>

          <div className="flex-1 overflow-auto border rounded-md">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Оборудование</TableHead>
                  <TableHead className="w-[280px]">Период</TableHead>
                  <TableHead className="w-[80px]">Кол-во</TableHead>
                  <TableHead className="w-[140px] text-right">Стоимость замены</TableHead>
                  <TableHead className="w-[50px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                      Корзина пуста
                    </TableCell>
                  </TableRow>
                ) : (
                  items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">
                        {item.name}
                        <div className="text-xs text-muted-foreground">{item.category_name}</div>
                      </TableCell>
                      <TableCell>
                        <DateTimeRangePicker
                          date={{
                            from: item.start_date ? parseISO(item.start_date) : undefined,
                            to: item.end_date ? parseISO(item.end_date) : undefined,
                          }}
                          setDate={(range) => {
                            updateItemDates(item.id, {
                              start: range?.from ? range.from.toISOString() : null,
                              end: range?.to ? range.to.toISOString() : null,
                            });
                          }}
                          className="h-8"
                        />
                      </TableCell>
                      <TableCell>
                        {item.serial_number ? (
                          <span className="text-xs text-muted-foreground">1 шт.</span>
                        ) : (
                          <Input
                            type="number"
                            min="1"
                            className="h-8 w-16"
                            value={item.quantity}
                            onChange={(event) => {
                              const value = parseInt(event.target.value, 10);
                              if (!Number.isNaN(value) && value > 0) {
                                updateQuantity(item.id, value);
                              }
                            }}
                          />
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {item.replacement_cost * item.quantity} ₽
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive"
                          aria-label={`Удалить ${item.name}`}
                          onClick={() => removeItem(item.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="mt-4 pt-4 border-t flex justify-between items-center">
            <div className="text-lg font-bold">
              Итого по стоимости замены: {items.reduce((sum, item) => sum + item.replacement_cost * item.quantity, 0)} ₽
            </div>
            <Button
              size="lg"
              type="submit"
              form="new-shipment-form"
              disabled={createShipmentMutation.isPending}
            >
              {createShipmentMutation.isPending && (
                <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
              )}
              <Save className="mr-2 h-4 w-4" />
              Создать отгрузку
            </Button>
          </div>
        </div>
      </div>

      <div className="w-full md:w-[400px] bg-card border rounded-lg p-4 shadow-sm flex flex-col h-full">
        <h2 className="text-lg font-semibold mb-4">Добавить оборудование</h2>
        <div className="flex-1 overflow-hidden">
          <EquipmentPicker
            onAdd={addItem}
            inCartIds={new Set(items.map((item) => item.id))}
          />
        </div>
      </div>
    </div>
  );
}
