import { useCallback, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { projectsService } from '../../../services/projects';
import { AddEquipmentPanel } from '../components/AddEquipmentPanel';
import { ProjectStatusBadge } from '../components/ProjectStatusBadge';
import { formatPeriod, positionsWord } from '../utils/addEquipmentSummary';

/**
 * Equipment staging as a full page for a selected shipment.
 *
 * Nested routes use the shipment id from the URL; the legacy
 * `/projects/:id/add-equipment` route resolves shipment number 1 among
 * non-deleted shipments and shows "not found" when it is absent.
 */
export default function ProjectAddEquipmentPage() {
  const { id, shipmentId } = useParams<{ id: string; shipmentId?: string }>();
  const navigate = useNavigate();
  const projectId = Number(id);
  const requestedShipmentId = shipmentId !== undefined ? Number(shipmentId) : null;

  const { data: project, isLoading, error } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  const shipment = useMemo(() => {
    if (!project) return undefined;
    if (requestedShipmentId !== null) {
      return project.shipments?.find((item) => item.id === requestedShipmentId);
    }
    return project.shipments?.find((item) => item.number === 1);
  }, [project, requestedShipmentId]);

  const goBack = useCallback(() => {
    if (shipment) {
      navigate(`/projects/${projectId}/shipments/${shipment.id}`);
      return;
    }
    navigate(`/projects/${projectId}`);
  }, [navigate, projectId, shipment]);

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  }
  if (error || !project) {
    return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;
  }
  if (!shipment) {
    return (
      <div className="flex h-full flex-col gap-4">
        <div className="flex shrink-0 flex-col gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
            data-testid="add-equipment-back"
            onClick={goBack}
          >
            <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
          </Button>
          <h1 className="text-2xl font-bold tracking-tight">Добавить оборудование</h1>
        </div>
        <div
          className="p-8 text-center text-muted-foreground"
          data-testid="add-equipment-no-shipment"
        >
          Отгрузка: не найдено
        </div>
      </div>
    );
  }

  const clientName = project.client_name ?? project.client?.name;
  const projectPositions = project.bookings?.length ?? 0;

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex shrink-0 flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
          data-testid="add-equipment-back"
          onClick={goBack}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к отгрузке
        </Button>

        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Добавить оборудование</h1>
          <div
            className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
            data-testid="add-equipment-page-meta"
          >
            <span className="text-muted-foreground">Проект:</span>
            <span className="font-semibold text-foreground">{project.name}</span>
            <ProjectStatusBadge status={project.status} className="text-xs" />
            {clientName && (
              <>
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                <span className="text-muted-foreground">Клиент:</span>
                <span>{clientName}</span>
              </>
            )}
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="text-muted-foreground">Отгрузка:</span>
            <span>{shipment.name}</span>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="text-muted-foreground">Период отгрузки:</span>
            <span>{formatPeriod(shipment.start_date, shipment.end_date)}</span>
            <span aria-hidden="true" className="text-border">
              ·
            </span>
            <span className="text-muted-foreground">В проекте:</span>
            <span>
              {projectPositions} {positionsWord(projectPositions)}
            </span>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <AddEquipmentPanel project={project} shipment={shipment} onDone={goBack} />
      </div>
    </div>
  );
}
