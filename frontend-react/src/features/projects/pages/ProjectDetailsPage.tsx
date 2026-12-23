import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { projectsService } from '../../../services/projects';
import { shipmentsService } from '../../../services/shipments';
import { clientsService } from '../../../services/clients';
import { ProjectStatus, ProjectCreate } from '../../../types/project';
import { PaymentStatusChanger } from '../components/PaymentStatusChanger';
import { Button } from '../../../components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../../../components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../../components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '../../../components/ui/dialog';
import { Textarea } from '../../../components/ui/textarea';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { formatPeriod } from '../utils/addEquipmentSummary';
import { getShipmentStatusPresentation, projectStatusPresentation } from '../utils/statusPresentation';
import { StatusBadge } from '../../../design-system/components/StatusBadge';
import { PageHeader } from '../../../design-system/components/PageHeader';
import { ArrowLeft, Trash2, Plus, User, Save, Edit, AlertTriangle } from 'lucide-react';
import { useState, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { format, isValid, parseISO } from 'date-fns';
import { DATE_FORMAT, TIME_FORMAT } from '../../../lib/date-formats';
import { queryKeys } from '@/lib/queryKeys';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';

function PeriodValue({ start, end }: { start: string; end: string }) {
  return (
    <>
      <time dateTime={start} className="flex items-baseline gap-x-1">
        <b className="font-semibold text-foreground">
          {format(parseISO(start), DATE_FORMAT)}
        </b>
        <span>{format(parseISO(start), TIME_FORMAT)}</span>
      </time>
      <span aria-hidden="true">–</span>
      <time dateTime={end} className="flex items-baseline gap-x-1">
        <b className="font-semibold text-foreground">
          {format(parseISO(end), DATE_FORMAT)}
        </b>
        <span>{format(parseISO(end), TIME_FORMAT)}</span>
      </time>
    </>
  );
}

export default function ProjectDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projectId = Number(id);

  const [isEditProjectOpen, setIsEditProjectOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The note draft must survive leaving and returning to the page: without an
  // infinite gc time the cache entry is dropped as soon as it has no observers.
  // Set once per project instead of on every keystroke.
  useEffect(() => {
    if (!projectId) return;
    queryClient.setQueryDefaults(queryKeys.project.noteDraft(projectId), { gcTime: Infinity });
  }, [projectId, queryClient]);

  // Edit Form State
  const [editForm, setEditForm] = useState<{
    name: string;
    client_id: string;
    start_date: string | null;
    end_date: string | null;
    description: string;
  }>({
    name: '',
    client_id: '',
    start_date: null,
    end_date: null,
    description: ''
  });

  const { data: project, isLoading, error } = useQuery({
    queryKey: queryKeys.project.detail(projectId),
    queryFn: () => projectsService.getById(projectId),
    enabled: !!projectId,
  });

  const { data: clients } = useQuery({
    queryKey: queryKeys.clients.all(),
    queryFn: clientsService.getAll,
    enabled: isEditProjectOpen
  });

  // Sync state when project loads
  useEffect(() => {
    if (project) {
      setNotes(queryClient.getQueryData<string>(queryKeys.project.noteDraft(project.id)) ?? project.notes ?? '');
      setEditForm({
        name: project.name,
        client_id: String(project.client_id),
        start_date: project.start_date,
        end_date: project.end_date,
        description: project.description || ''
      });
    }
  }, [project, queryClient]);

  const sortedShipments = useMemo(
    () => [...(project?.shipments ?? [])].sort((a, b) => a.number - b.number),
    [project?.shipments]
  );

  // Mutations
  const updateProjectMutation = useMutation({
    mutationFn: (data: Partial<ProjectCreate>) => projectsService.update(projectId, { id: projectId, ...data }),
  });

  const deleteProjectMutation = useMutation({
    mutationFn: async () => {
      const equipmentIds = new Set<number>();
      for (const booking of project?.bookings ?? []) {
        if (booking.equipment_id) equipmentIds.add(booking.equipment_id);
      }
      // Positions of completed/cancelled shipments are hidden from
      // project.bookings, so collect them from every shipment card before the
      // project disappears.
      await Promise.all(
        sortedShipments.map(async (shipment) => {
          try {
            const detail = await shipmentsService.getById(projectId, shipment.id);
            for (const booking of detail.bookings ?? []) {
              if (booking.equipment_id) equipmentIds.add(booking.equipment_id);
            }
          } catch (error) {
            console.error(error);
          }
        }),
      );
      await projectsService.delete(projectId);
      return equipmentIds;
    },
    onSuccess: async (equipmentIds) => {
      // The project and its shipments are deleted: drop their cache entries
      // instead of refetching them.
      queryClient.removeQueries({ queryKey: queryKeys.project.detail(projectId) });
      queryClient.removeQueries({ queryKey: queryKeys.shipments.list(projectId) });
      queryClient.removeQueries({ queryKey: queryKeys.shipment.detail(projectId) });
      queryClient.removeQueries({
        queryKey: queryKeys.shipment.bookingsAll(projectId),
      });
      setIsDeleteDialogOpen(false);
      toast.success('Проект удален', { duration: 2000 });
      navigate('/projects');
      const invalidations = [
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
    },
    onError: (err) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Ошибка при удалении проекта';
      toast.error(message);
      console.error(err);
    }
  });

  const handleSaveNotes = () => {
    updateProjectMutation.mutate({ notes: notes }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) });
        if (queryClient.getQueryData(queryKeys.project.noteDraft(projectId)) === notes) {
          queryClient.removeQueries({ queryKey: queryKeys.project.noteDraft(projectId), exact: true });
        }
        toast.success('Заметки сохранены', { duration: 2000 });
      },
      onError: () => toast.error('Ошибка сохранения заметок'),
    });
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || isSubmitting) return;

    setIsSubmitting(true);

    // Planned dates are optional, but must be sent as a pair: both set or both null
    const newStart = editForm.start_date ? parseISO(editForm.start_date) : null;
    const newEnd = editForm.end_date ? parseISO(editForm.end_date) : null;

    if (
      (newStart === null) !== (newEnd === null) ||
      (newStart !== null && !isValid(newStart)) ||
      (newEnd !== null && !isValid(newEnd))
    ) {
      toast.error('Некорректный формат даты');
      setIsSubmitting(false);
      return;
    }

    try {
      await updateProjectMutation.mutateAsync({
        name: editForm.name,
        // Guard against Number('') === 0 wiping client_id if the field is empty
        client_id: editForm.client_id ? Number(editForm.client_id) : project.client_id,
        start_date: editForm.start_date,
        end_date: editForm.end_date,
        description: editForm.description,
      });

      // Project dates changing must not cascade onto shipment positions.
      toast.success('Проект обновлен', { duration: 2000 });

      // Always refresh from server so the UI reflects true post-update state
      queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) });
      setIsEditProjectOpen(false);
    } catch (err) {
      // Project update failed — keep dialog open, form preserved
      toast.error('Ошибка при обновлении проекта');
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  if (error || !project) return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;

  const hasSummary = Boolean(project.summary_start_date && project.summary_end_date);
  const hasPlan = Boolean(project.start_date && project.end_date);

  return (
    <div className="h-full flex flex-col space-y-4 overflow-hidden">
      {/* Header */}
      <div className="flex flex-col gap-2 shrink-0">
        <Button variant="ghost" size="sm" className="w-fit -ml-2 text-muted-foreground h-6 text-xs" onClick={() => navigate('/projects')}>
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к списку
        </Button>
        <PageHeader
          title={project.name}
          actions={
            <>
              <Button variant="outline" size="sm" className="h-7 px-2 text-xs @5xl:px-3" aria-label="Редактировать проект" onClick={() => setIsEditProjectOpen(true)}>
                <Edit className="h-3 w-3 @5xl:mr-1" />
                <span className="hidden @5xl:inline">Редактировать</span>
              </Button>
              <Select
                value={project.status}
                onValueChange={(val) => updateProjectMutation.mutate(
                  { status: val as ProjectStatus },
                  {
                    onSuccess: () => {
                      queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) });
                      toast.success('Статус обновлен', { duration: 2000 });
                    },
                    onError: () => toast.error('Ошибка обновления статуса'),
                  }
                )}
              >
                <SelectTrigger className="w-[130px] h-7 text-xs" aria-label="Статус проекта">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(projectStatusPresentation).map(([key, val]) => (
                    <SelectItem key={key} value={key}>{val.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="destructive" size="icon" className="ml-2 h-7 w-7" onClick={() => setIsDeleteDialogOpen(true)} aria-label="Удалить проект">
                <Trash2 className="h-3 w-3" />
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <User className="h-3 w-3 shrink-0" aria-hidden="true" />
            Клиент:{' '}
            <span className="font-medium text-foreground">
              {project.client_name ? (
                <Link to={`/clients/${project.client_id}`} title={project.client_name} className="hover:underline hover:text-primary transition-colors">
                  {project.client_name}
                </Link>
              ) : 'Нет клиента'}
            </span>
          </span>
          {hasSummary && (
            <span
              data-testid="project-summary-period"
              className="flex items-baseline gap-x-1 whitespace-nowrap"
            >
              Сводный период:
              <PeriodValue
                start={project.summary_start_date!}
                end={project.summary_end_date!}
              />
            </span>
          )}
          {hasPlan && (
            <span
              data-testid="project-plan-period"
              className="flex items-baseline gap-x-1 whitespace-nowrap"
            >
              Плановый период:
              <PeriodValue start={project.start_date!} end={project.end_date!} />
            </span>
          )}
          {!hasSummary && !hasPlan && (
            <span className="flex items-baseline gap-x-1 whitespace-nowrap">
              Период: <span>—</span>
            </span>
          )}
          {project.payment_status && (
            <PaymentStatusChanger
              projectId={projectId}
              currentStatus={project.payment_status}
            />
          )}
        </div>
        {project.description && (
          <p className="max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
            {project.description}
          </p>
        )}
      </div>

      {/* Notes */}
      <div className="bg-card border rounded-md p-3 shadow-sm shrink-0">
        <h3 className="font-semibold mb-2 text-sm">Заметки</h3>
        <div className="flex flex-col gap-2">
          <Textarea
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              queryClient.setQueryData(queryKeys.project.noteDraft(projectId), e.target.value);
            }}
            placeholder="Добавьте заметки к проекту..."
            className="resize-none min-h-[60px] text-xs"
          />
          <Button size="sm" variant="secondary" onClick={handleSaveNotes} className="self-end h-6 text-xs" disabled={notes === project.notes}>
            <Save className="mr-1 h-3 w-3"/>
            Сохранить заметки
          </Button>
        </div>
      </div>

      {/* Shipments */}
      <div className="bg-card border rounded-md shadow-sm flex-1 flex flex-col min-h-[240px] overflow-hidden" data-testid="project-shipments">
        <div className="p-2 border-b flex justify-between items-center shrink-0 bg-muted/20">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            Отгрузки
            <span className="bg-secondary text-secondary-foreground px-1.5 py-0.5 rounded-full text-[0.625rem]">
              {sortedShipments.length}
            </span>
          </h2>
          <Button
            size="sm"
            className="h-6 text-xs"
            data-testid="create-shipment-open"
            onClick={() => navigate(`/projects/${project.id}/shipments/new`)}
          >
            <Plus className="mr-1 h-3 w-3" /> Создать отгрузку
          </Button>
        </div>
        <div className="flex-1 overflow-auto">
          {sortedShipments.length > 0 ? (
            <Table className="text-xs">
              <TableHeader>
                <TableRow className="h-8">
                  <TableHead className="h-8 py-0">Название</TableHead>
                  <TableHead className="h-8 py-0">Контакт</TableHead>
                  <TableHead className="h-8 py-0">Период</TableHead>
                  <TableHead className="h-8 py-0">Статус</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedShipments.map((shipment) => {
                  const presentation = getShipmentStatusPresentation(shipment.status);
                  return (
                    <TableRow
                      key={shipment.id}
                      className="h-8 cursor-pointer"
                      data-testid={`shipment-row-${shipment.number}`}
                      onClick={() => navigate(`/projects/${project.id}/shipments/${shipment.id}`)}
                    >
                      <TableCell className="py-1 font-medium">
                        <Link
                          to={`/projects/${project.id}/shipments/${shipment.id}`}
                          className="hover:underline hover:text-primary transition-colors"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {shipment.name}
                        </Link>
                      </TableCell>
                      <TableCell className="py-1">{shipment.contact_client_name || '—'}</TableCell>
                      <TableCell className="py-1">
                        {formatPeriod(shipment.start_date, shipment.end_date)}
                      </TableCell>
                      <TableCell className="py-1">
                        <StatusBadge tone={presentation.tone}>
                          {presentation.label}
                        </StatusBadge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <div className="p-4 text-center text-xs text-muted-foreground">Отгрузок пока нет</div>
          )}
        </div>
      </div>

      {/* Edit Project Dialog */}
      <Dialog open={isEditProjectOpen} onOpenChange={(o) => { if (!isSubmitting) setIsEditProjectOpen(o); }}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Редактировать проект</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-name">Название проекта</Label>
              <Input
                id="edit-name"
                value={editForm.name}
                onChange={(e) => setEditForm({...editForm, name: e.target.value})}
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-client">Клиент</Label>
              <Select
                value={editForm.client_id}
                onValueChange={(val) => setEditForm({...editForm, client_id: val})}
              >
                <SelectTrigger id="edit-client">
                  <SelectValue placeholder="Выберите клиента" />
                </SelectTrigger>
                <SelectContent>
                  {clients?.map((client) => (
                    <SelectItem key={client.id} value={String(client.id)}>{client.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>Период проекта</Label>
              <DateTimeRangePicker
                date={{
                  from: editForm.start_date ? parseISO(editForm.start_date) : undefined,
                  to: editForm.end_date ? parseISO(editForm.end_date) : undefined
                }}
                setDate={(range) => {
                  setEditForm({
                    ...editForm,
                    start_date: range?.from ? range.from.toISOString() : null,
                    end_date: range?.to ? range.to.toISOString() : null
                  });
                }}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-desc">Описание</Label>
              <Textarea
                id="edit-desc"
                value={editForm.description}
                onChange={(e) => setEditForm({...editForm, description: e.target.value})}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIsEditProjectOpen(false)} disabled={isSubmitting}>Отмена</Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Сохранение...' : 'Сохранить'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={isDeleteDialogOpen}
        onOpenChange={(open) => {
          if (deleteProjectMutation.isPending) return;
          setIsDeleteDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" /> Удалить проект?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Вы уверены, что хотите удалить проект "{project.name}"?{' '}
              <span data-testid="delete-project-shipments-count">
                {sortedShipments.length === 0
                  ? 'Отгрузок нет — будет скрыт только проект.'
                  : `Будут удалены отгрузки: ${sortedShipments.length} (включая завершённые и отменённые).`}
              </span>{' '}
              Проект, отгрузки и позиции сохранятся в базе, но станут недоступны
              в интерфейсе.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setIsDeleteDialogOpen(false)}
              disabled={deleteProjectMutation.isPending}
            >
              Отмена
            </Button>
            <Button
              variant="destructive"
              data-testid="confirm-delete-project"
              onClick={() => deleteProjectMutation.mutate()}
              disabled={deleteProjectMutation.isPending}
            >
              {deleteProjectMutation.isPending ? 'Удаление...' : 'Удалить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
