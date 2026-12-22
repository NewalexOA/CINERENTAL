import { useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { projectsService } from '../../../services/projects';
import { AddEquipmentPanel } from '../components/AddEquipmentPanel';
import { ProjectStatusBadge } from '../components/ProjectStatusBadge';
import { formatPeriod, positionsWord } from '../utils/addEquipmentSummary';

/**
 * Equipment staging as a full page: the header names where the positions go,
 * and the panel below owns the scan, the catalogue and the cart.
 */
export default function ProjectAddEquipmentPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const projectId = Number(id);

  const goBack = useCallback(() => {
    navigate(`/projects/${projectId}`);
  }, [navigate, projectId]);

  const { data: project, isLoading, error } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  }
  if (error || !project) {
    return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;
  }

  const shipment = project.shipments?.find((item) => item.number === 1);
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
        <div className="p-8 text-center text-muted-foreground" data-testid="add-equipment-no-shipment">
          Создайте отгрузку, чтобы добавить оборудование.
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
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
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
