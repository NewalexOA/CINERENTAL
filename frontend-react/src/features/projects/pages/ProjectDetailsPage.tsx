import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { projectsService } from '../../../services/projects';
import { shipmentsService } from '../../../services/shipments';
import { clientsService } from '../../../services/clients';
import {
  Project,
  ProjectStatus,
  ProjectUpdate,
} from '../../../types/project';
import { PaymentStatusChanger } from '../components/PaymentStatusChanger';
import { ClientCombobox, ClientOption } from '../components/ClientCombobox';
import { InlineEditableText } from '../components/InlineEditableText';
import { InlinePeriodPicker } from '../components/InlinePeriodPicker';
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
import { formatPeriod } from '../utils/addEquipmentSummary';
import {
  getShipmentStatusPresentation,
  isShipmentMutableStatus,
  projectStatusPresentation,
} from '../utils/statusPresentation';
import { StatusBadge } from '../../../design-system/components/StatusBadge';
import { PageHeader } from '../../../design-system/components/PageHeader';
import { ArrowLeft, Trash2, Plus, User, AlertTriangle, ExternalLink } from 'lucide-react';
import { useEffect, useState, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { format, isValid, parseISO } from 'date-fns';
import { DATE_FORMAT, TIME_FORMAT } from '../../../lib/date-formats';
import { queryKeys } from '@/lib/queryKeys';

type ProjectField = 'name' | 'client' | 'period' | 'description' | 'status' | 'notes';

const PROJECT_SAVE_ERROR = 'Ошибка при обновлении проекта';

function projectSaveErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : PROJECT_SAVE_ERROR;
}

function validateProjectPeriod(
  start: string | null,
  end: string | null,
): string | null {
  if (!start || !end) return 'Некорректный формат даты';
  const from = parseISO(start);
  const to = parseISO(end);
  if (!isValid(from) || !isValid(to)) return 'Некорректный формат даты';
  if (from >= to) return 'Дата окончания должна быть позже даты начала';
  return null;
}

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

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [savingFields, setSavingFields] = useState<Set<ProjectField>>(() => new Set());
  const patchQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Unsaved project notes draft must survive leaving and returning to the page.
  const [noteDraft, setNoteDraft] = useState<string | undefined>(() =>
    queryClient.getQueryData<string>(queryKeys.project.noteDraft(projectId)),
  );
  useEffect(() => {
    if (!projectId) return;
    queryClient.setQueryDefaults(queryKeys.project.noteDraft(projectId), {
      gcTime: Infinity,
    });
    setNoteDraft(
      queryClient.getQueryData<string>(queryKeys.project.noteDraft(projectId)),
    );
  }, [projectId, queryClient]);

  const { data: project, isLoading, error } = useQuery({
    queryKey: queryKeys.project.detail(projectId),
    queryFn: () => projectsService.getById(projectId),
    enabled: !!projectId,
  });

  const {
    data: clients,
    isLoading: isClientsLoading,
    isError: isClientsError,
  } = useQuery({
    queryKey: queryKeys.clients.all(),
    queryFn: clientsService.getAll,
    enabled: contactOpen,
  });

  const sortedShipments = useMemo(
    () => [...(project?.shipments ?? [])].sort((a, b) => a.number - b.number),
    [project?.shipments]
  );

  const isSaving = (field: ProjectField) => savingFields.has(field);

  const markSaving = (field: ProjectField, pending: boolean) => {
    setSavingFields((current) => {
      const next = new Set(current);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  /** Field updates are serialized so a later save never overwrites an earlier one. */
  const saveProjectFields = (
    payload: ProjectUpdate,
    successMessage?: string,
  ): Promise<void> => {
    const run = patchQueueRef.current.then(async () => {
      const updated = await projectsService.update(projectId, payload);
      queryClient.setQueryData<Project>(queryKeys.project.detail(projectId), (current) =>
        current ? { ...current, ...updated } : updated,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.project.detail(projectId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
      ]);
      if (successMessage) {
        toast.success(successMessage, { duration: 2000 });
      }
    });
    patchQueueRef.current = run.catch(() => undefined);
    return run;
  };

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

  const handleSaveName = async (nextName: string) => {
    if (isSaving('name')) return;
    markSaving('name', true);
    try {
      await saveProjectFields({ name: nextName }, 'Проект обновлен');
    } catch (err) {
      toast.error(projectSaveErrorMessage(err));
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
      await saveProjectFields({ description: nextDescription }, 'Проект обновлен');
    } catch (err) {
      toast.error(projectSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('description', false);
    }
  };

  const handleSelectClient = async (client: ClientOption) => {
    setContactOpen(false);
    if (!project || isSaving('client') || client.id === project.client_id) return;
    markSaving('client', true);
    try {
      await saveProjectFields({ client_id: client.id }, 'Проект обновлен');
    } catch (err) {
      toast.error(projectSaveErrorMessage(err));
      console.error(err);
    } finally {
      markSaving('client', false);
    }
  };

  const handleSavePeriod = async (start: string | null, end: string | null) => {
    if (isSaving('period')) return;
    markSaving('period', true);
    try {
      await saveProjectFields(
        { start_date: start, end_date: end },
        'Проект обновлен',
      );
    } catch (err) {
      toast.error(projectSaveErrorMessage(err));
      console.error(err);
      throw err;
    } finally {
      markSaving('period', false);
    }
  };

  const handleStatusChange = async (value: string) => {
    if (!project || isSaving('status') || value === project.status) return;
    markSaving('status', true);
    try {
      await saveProjectFields(
        { status: value as ProjectStatus },
        'Статус обновлен',
      );
    } catch (err) {
      toast.error(projectSaveErrorMessage(err));
      console.error(err);
    } finally {
      markSaving('status', false);
    }
  };

  const handleSaveNotes = async (nextNotes: string) => {
    if (isSaving('notes')) return;
    markSaving('notes', true);
    try {
      await saveProjectFields({ notes: nextNotes });
      toast.success('Заметки сохранены', { duration: 2000 });
    } catch (err) {
      toast.error('Ошибка сохранения заметок');
      console.error(err);
      throw err;
    } finally {
      markSaving('notes', false);
    }
  };

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  if (error || !project) return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;

  const hasPlan = Boolean(project.start_date && project.end_date);
  const hasUnfinishedShipments = (project.shipments ?? []).some((shipment) =>
    isShipmentMutableStatus(shipment.status),
  );

  return (
    <div className="h-full flex flex-col space-y-4 overflow-hidden">
      {/* Header */}
      <div className="flex flex-col gap-2 shrink-0">
        <Button variant="ghost" size="sm" className="w-fit -ml-2 text-muted-foreground h-6 text-xs" onClick={() => navigate('/projects')}>
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к списку
        </Button>
        <PageHeader
          titleText={project.name}
          title={
            <InlineEditableText
              value={project.name}
              onSave={handleSaveName}
              label="Название проекта"
              required
              requiredMessage="Введите название проекта"
              onInvalid={(message) => toast.error(message)}
              disabled={isSaving('name')}
              displayClassName="block max-w-full truncate text-xl font-semibold tracking-tight text-foreground"
              inputClassName="h-8 w-[320px] max-w-full text-lg font-semibold"
              testId="project-name"
              savingTestId="project-name-saving"
            />
          }
          actions={
            <>
              <Select
                value={project.status}
                onValueChange={(val) => void handleStatusChange(val)}
                disabled={isSaving('status')}
              >
                <SelectTrigger className="w-[130px] h-7 text-xs" aria-label="Статус проекта">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(projectStatusPresentation).map(([key, val]) => {
                    const completionBlocked =
                      key === ProjectStatus.COMPLETED &&
                      project.status !== ProjectStatus.COMPLETED &&
                      hasUnfinishedShipments;
                    return (
                      <SelectItem
                        key={key}
                        value={key}
                        disabled={completionBlocked}
                        title={
                          completionBlocked
                            ? 'Нельзя завершить проект: есть незавершённые отгрузки'
                            : undefined
                        }
                      >
                        {val.label}
                        {completionBlocked && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            {' — есть незавершённые отгрузки'}
                          </span>
                        )}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <Button
                variant="destructive"
                size="icon"
                className="ml-2 h-7 w-7"
                onClick={() => setIsDeleteDialogOpen(true)}
                aria-label="Удалить проект"
                disabled={savingFields.size > 0}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <User className="h-3 w-3 shrink-0" aria-hidden="true" />
            Клиент:{' '}
            <ClientCombobox
              open={contactOpen}
              onOpenChange={setContactOpen}
              clients={clients}
              selectedId={project.client_id}
              selectedName={project.client_name}
              onSelect={(client) => void handleSelectClient(client)}
              loading={isClientsLoading}
              error={isClientsError}
              disabled={isSaving('client')}
              triggerLabel="Клиент"
              placeholder="Нет клиента"
              testId="project-client"
            />
            {project.client_id && (
              <Link
                to={`/clients/${project.client_id}`}
                aria-label="Открыть карточку клиента"
                title={project.client_name ?? 'Карточка клиента'}
                data-testid="project-client-link"
                className="inline-flex items-center text-muted-foreground transition-colors hover:text-primary"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </Link>
            )}
          </span>
          {hasPlan ? (
            <InlinePeriodPicker
              label="Период проекта"
              start={project.start_date}
              end={project.end_date}
              onSave={handleSavePeriod}
              validate={validateProjectPeriod}
              allowClear
              disabled={isSaving('period')}
              testId="project-plan-period"
              triggerClassName="font-normal text-muted-foreground"
              savingTestId="project-period-saving"
            >
              <span>Плановый период:</span>
              <PeriodValue start={project.start_date!} end={project.end_date!} />
            </InlinePeriodPicker>
          ) : (
            <InlinePeriodPicker
              label="Период проекта"
              start={null}
              end={null}
              onSave={handleSavePeriod}
              validate={validateProjectPeriod}
              allowClear
              disabled={isSaving('period')}
              triggerClassName="font-normal text-muted-foreground"
              savingTestId="project-period-saving"
            >
              <span>Период:</span>
              <span>—</span>
            </InlinePeriodPicker>
          )}
          {project.payment_status && (
            <PaymentStatusChanger
              projectId={projectId}
              currentStatus={project.payment_status}
            />
          )}
        </div>
      </div>

      {/* Description */}
      <div
        className="bg-card border rounded-md p-3 shadow-sm shrink-0"
        data-testid="project-description-card"
      >
        <h3 className="font-semibold mb-2 text-sm">Описание проекта</h3>
        <InlineEditableText
          value={project.description ?? ''}
          onSave={handleSaveDescription}
          label="Описание"
          placeholder="Описание проекта"
          emptyText="Добавить описание"
          multiline
          disabled={isSaving('description')}
          className="w-full"
          displayClassName="block w-full whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
          inputClassName="min-h-[60px] w-full text-xs"
          testId="project-description"
          savingTestId="project-description-saving"
        />
      </div>

      {/* Notes */}
      <div
        className="bg-card border rounded-md p-3 shadow-sm shrink-0"
        data-testid="project-notes-card"
      >
        <h3 className="font-semibold mb-2 text-sm">Заметки</h3>
        <InlineEditableText
          value={project.notes ?? ''}
          onSave={handleSaveNotes}
          label="Заметки"
          placeholder="Добавьте заметки к проекту..."
          emptyText="Добавить заметки"
          multiline
          disabled={isSaving('notes')}
          className="w-full"
          displayClassName="block w-full whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground"
          inputClassName="min-h-[60px] w-full text-xs"
          testId="project-notes"
          savingTestId="project-notes-saving"
          initialDraft={noteDraft}
          onDraftChange={(draft) => {
            setNoteDraft(draft ?? undefined);
            if (draft === null) {
              queryClient.removeQueries({
                queryKey: queryKeys.project.noteDraft(projectId),
                exact: true,
              });
            } else {
              queryClient.setQueryData(
                queryKeys.project.noteDraft(projectId),
                draft,
              );
            }
          }}
        />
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
