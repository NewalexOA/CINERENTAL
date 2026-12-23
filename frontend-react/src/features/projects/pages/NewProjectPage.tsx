import { useState, useMemo } from 'react';
import { useCart } from '../../../context/CartContext';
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
  TableRow
} from '../../../components/ui/table';
import { Trash2, Save, Check, ChevronsUpDown } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { projectsService } from '../../../services/projects';
import { clientsService } from '../../../services/clients';
import { equipmentService } from '../../../services/equipment';
import { toast } from 'sonner';
import { useNavigate, useLocation } from 'react-router-dom';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '../../../components/ui/command';
import { cn } from '../../../lib/utils';
import { queryKeys } from '@/lib/queryKeys';
import { ProjectStatus } from '../../../types/project';
import { ClientStatus } from '../../../types/client';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { parseISO } from 'date-fns';

export default function NewProjectPage() {
  const { items, addItem, removeItem, updateQuantity, updateItemDates, clearCart, dates, setDates } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  // Project Form State — pre-fill with session name if navigated from scanner
  const rawState = location.state;
  const [name, setName] = useState(
    rawState !== null && typeof rawState === 'object' && 'sessionName' in rawState && typeof (rawState as Record<string, unknown>).sessionName === 'string'
      ? ((rawState as Record<string, unknown>).sessionName as string).trim()
      : ''
  );
  const [clientId, setClientId] = useState('');
  const [clientOpen, setClientOpen] = useState(false);
  const [description, setDescription] = useState('');

  const [isApplyingDates, setIsApplyingDates] = useState(false);

  const { data: clients } = useQuery({
    queryKey: queryKeys.clients.active(),
    queryFn: async () => {
      const all = await clientsService.getAll();
      return all.filter(c => c.status === ClientStatus.ACTIVE);
    }
  });

  const selectedClient = useMemo(
    () => clients?.find(c => String(c.id) === clientId),
    [clients, clientId]
  );

  const applyProjectDatesToAll = async () => {
    if (!dates.start || !dates.end) {
      toast.warning('Сначала выберите даты проекта');
      return;
    }
    if (items.length === 0) return;

    setIsApplyingDates(true);
    let conflictsCount = 0;

    for (const item of items) {
      try {
        const result = await equipmentService.checkAvailability(item.id, dates.start, dates.end);
        if (result.is_available) {
          updateItemDates(item.id, { start: dates.start, end: dates.end });
        } else {
          conflictsCount++;
        }
      } catch (e) {
        console.error(e);
      }
    }

    setIsApplyingDates(false);

    if (conflictsCount > 0) {
      toast.warning(`Применено с конфликтами: ${conflictsCount} позиций недоступны.`);
    } else {
      toast.success('Даты применены ко всем позициям');
    }
  };

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      // One atomic request: project + «Отгрузка №1» + bookings.
      return projectsService.create({
        name,
        client_id: Number(clientId),
        start_date: dates.start || null,
        end_date: dates.end || null,
        description,
        status: ProjectStatus.DRAFT,
        bookings: items.map(i => ({
          equipment_id: i.id,
          start_date: i.start_date!,
          end_date: i.end_date!,
          quantity: i.quantity
        }))
      });
    },
    onSuccess: async (project) => {
      toast.success('Проект успешно создан');
      const equipmentIds = new Set(items.map((item) => item.id));
      const invalidations = [
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.project.detail(project.id),
        }),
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
      clearCart();
      navigate(`/projects/${project.id}`);
    },
    onError: (err) => {
      toast.error('Ошибка при создании проекта');
      console.error(err);
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !clientId) {
      toast.error('Заполните название и основного клиента');
      return;
    }
    // Positions are optional; if present, every position needs its dates.
    const missingDates = items.some(i => !i.start_date || !i.end_date);
    if (missingDates) {
      toast.warning('У некоторых позиций не указаны даты бронирования');
      return;
    }
    createProjectMutation.mutate();
  };

  return (
    <div className="h-full flex flex-col md:flex-row gap-4 overflow-hidden">
      {/* Left: Project Details & Cart */}
      <div className="flex-1 flex flex-col gap-4 overflow-auto p-1">
        <div className="bg-card border rounded-lg p-4 shadow-sm">
          <h2 className="text-lg font-semibold mb-4">Детали проекта</h2>
          <form className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Название проекта *</Label>
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Съемка клипа" />
            </div>

            <div className="space-y-2">
              <Label htmlFor="client">Клиент *</Label>
              <Popover open={clientOpen} onOpenChange={setClientOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" aria-expanded={clientOpen} className="w-full justify-between font-normal">
                    {selectedClient?.name ?? 'Поиск клиента...'}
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
                              setClientId(String(client.id));
                              setClientOpen(false);
                            }}
                          >
                            <Check className={cn('mr-2 h-4 w-4', clientId === String(client.id) ? 'opacity-100' : 'opacity-0')} />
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
              <Label>Период проекта</Label>
              <DateTimeRangePicker
                 date={{
                   from: dates.start ? parseISO(dates.start) : undefined,
                   to: dates.end ? parseISO(dates.end) : undefined
                 }}
                 setDate={(range) => {
                   setDates({
                     start: range?.from ? range.from.toISOString() : null,
                     end: range?.to ? range.to.toISOString() : null
                   })
                 }}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Описание</Label>
              <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          </form>
        </div>

        <div className="bg-card border rounded-lg p-4 shadow-sm flex-1 flex flex-col min-h-[300px]">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-lg font-semibold">Корзина ({items.length})</h2>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={applyProjectDatesToAll} disabled={isApplyingDates}>
                {isApplyingDates ? 'Проверка...' : 'Применить даты ко всем'}
              </Button>
              <Button variant="ghost" size="sm" onClick={clearCart} className="text-destructive">Очистить</Button>
            </div>
          </div>

          <div className="flex-1 overflow-auto border rounded-md">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Оборудование</TableHead>
                  <TableHead className="w-[280px]">Период</TableHead>
                  <TableHead className="w-[80px]">Кол-во</TableHead>
                  <TableHead className="w-[100px] text-right">Цена</TableHead>
                  <TableHead className="w-[50px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">Корзина пуста</TableCell></TableRow>
                ) : items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="font-medium">
                      {item.name}
                      <div className="text-xs text-muted-foreground">{item.category_name}</div>
                    </TableCell>
                    <TableCell>
                      <DateTimeRangePicker
                         date={{
                           from: item.start_date ? parseISO(item.start_date) : undefined,
                           to: item.end_date ? parseISO(item.end_date) : undefined
                         }}
                         setDate={(range) => {
                           updateItemDates(item.id, {
                             start: range?.from ? range.from.toISOString() : null,
                             end: range?.to ? range.to.toISOString() : null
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
                          onChange={(e) => {
                            const val = parseInt(e.target.value, 10);
                            if (!isNaN(val) && val > 0) updateQuantity(item.id, val);
                          }}
                        />
                      )}
                    </TableCell>
                    <TableCell className="text-right">{item.replacement_cost * item.quantity} ₽</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => removeItem(item.id)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="mt-4 pt-4 border-t flex justify-between items-center">
            <div className="text-lg font-bold">
              Итого: {items.reduce((sum, i) => sum + i.replacement_cost * i.quantity, 0)} ₽
            </div>
            <Button size="lg" onClick={handleSubmit} disabled={createProjectMutation.isPending}>
              {createProjectMutation.isPending && <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"></span>}
              <Save className="mr-2 h-4 w-4" />
              Создать проект
            </Button>
          </div>
        </div>
      </div>

      {/* Right: Equipment Picker */}
      <div className="w-full md:w-[400px] bg-card border rounded-lg p-4 shadow-sm flex flex-col h-full">
        <h2 className="text-lg font-semibold mb-4">Добавить оборудование</h2>
        <div className="flex-1 overflow-hidden">
          <EquipmentPicker onAdd={addItem} />
        </div>
      </div>
    </div>
  );
}
