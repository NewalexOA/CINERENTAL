import { useCallback, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { projectsService } from '../../../services/projects';
import { EquipmentAcceptancePanel } from '../components/EquipmentAcceptancePanel';
import { ProjectStatusBadge } from '../components/ProjectStatusBadge';
import { formatPeriod } from '../utils/addEquipmentSummary';

/**
 * Acceptance of equipment of a selected shipment as a full page.
 *
 * Nested routes use the shipment id from the URL; the legacy
 * `/projects/:id/acceptance` route resolves shipment number 1 among
 * non-deleted shipments and shows "not found" when it is absent.
 */
export default function ProjectAcceptancePage() {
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
            data-testid="acceptance-back"
            onClick={goBack}
          >
            <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
          </Button>
          <h1 className="text-2xl font-bold tracking-tight">Приёмка оборудования</h1>
        </div>
        <div
          className="p-8 text-center text-muted-foreground"
          data-testid="acceptance-no-shipment"
        >
          Отгрузка: не найдено
        </div>
      </div>
    );
  }

  const clientName = project.client_name ?? project.client?.name;

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex shrink-0 flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
          data-testid="acceptance-back"
          onClick={goBack}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к отгрузке
        </Button>

        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Приёмка оборудования</h1>
          <div
            className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
            data-testid="acceptance-page-meta"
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
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <EquipmentAcceptancePanel
          project={project}
          shipment={shipment}
          onDone={goBack}
          onCancel={goBack}
        />
      </div>
    </div>
  );
}
