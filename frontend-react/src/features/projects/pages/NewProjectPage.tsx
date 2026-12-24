import { useState, useMemo } from 'react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Textarea } from '../../../components/ui/textarea';
import { Save, Check, ChevronsUpDown } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { projectsService } from '../../../services/projects';
import { clientsService } from '../../../services/clients';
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
  const [period, setPeriod] = useState<{ start: string | null; end: string | null }>({
    start: null,
    end: null,
  });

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

  const createProjectMutation = useMutation({
    mutationFn: async () => {
      return projectsService.create({
        name,
        client_id: Number(clientId),
        start_date: period.start,
        end_date: period.end,
        description,
        status: ProjectStatus.DRAFT,
      });
    },
    onSuccess: async (project) => {
      toast.success('Проект успешно создан');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.project.detail(project.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
      ]);
      navigate(`/projects/${project.id}`);
    },
    onError: (err) => {
      toast.error('Ошибка при создании проекта');
      console.error(err);
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (createProjectMutation.isPending) return;
    if (!name || !clientId) {
      toast.error('Заполните название и основного клиента');
      return;
    }
    const hasStart = period.start !== null;
    const hasEnd = period.end !== null;
    if (hasStart !== hasEnd) {
      toast.error('Укажите обе даты периода проекта или оставьте поле пустым');
      return;
    }
    if (period.start && period.end && new Date(period.start) >= new Date(period.end)) {
      toast.error('Дата начала периода должна быть раньше даты окончания');
      return;
    }
    createProjectMutation.mutate();
  };

  return (
    <div className="h-full overflow-auto p-1">
      <div className="max-w-2xl bg-card border rounded-lg p-4 shadow-sm">
        <h2 className="text-lg font-semibold mb-4">Детали проекта</h2>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <Label htmlFor="name">Название проекта *</Label>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Съемка клипа" />
          </div>

          <div className="space-y-2">
            <Label htmlFor="client">Клиент *</Label>
            <Popover open={clientOpen} onOpenChange={setClientOpen}>
              <PopoverTrigger asChild>
                <Button id="client" type="button" variant="outline" role="combobox" aria-expanded={clientOpen} className="w-full justify-between font-normal">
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
            <Label htmlFor="project-period">Период проекта</Label>
            <DateTimeRangePicker
              id="project-period"
              date={{
                from: period.start ? parseISO(period.start) : undefined,
                to: period.end ? parseISO(period.end) : undefined
              }}
              setDate={(range) => {
                setPeriod({
                  start: range?.from ? range.from.toISOString() : null,
                  end: range?.to ? range.to.toISOString() : null
                });
              }}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">Описание</Label>
            <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <div className="flex justify-end pt-2">
            <Button type="submit" size="lg" disabled={createProjectMutation.isPending}>
              {createProjectMutation.isPending && <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"></span>}
              <Save className="mr-2 h-4 w-4" />
              Создать проект
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
