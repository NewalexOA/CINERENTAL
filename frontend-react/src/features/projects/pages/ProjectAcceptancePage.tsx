import { useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';

import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { projectsService } from '../../../services/projects';
import { ProjectStatus } from '../../../types/project';
import { EquipmentAcceptancePanel } from '../components/EquipmentAcceptancePanel';

const statusMap: Record<
  string,
  {
    label: string;
    variant: 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning';
  }
> = {
  [ProjectStatus.DRAFT]: { label: 'Черновик', variant: 'secondary' },
  [ProjectStatus.ACTIVE]: { label: 'Активен', variant: 'default' },
  [ProjectStatus.COMPLETED]: { label: 'Завершен', variant: 'success' },
  [ProjectStatus.CANCELLED]: { label: 'Отменен', variant: 'destructive' },
};

/**
 * Story 4–6 — acceptance of a project's equipment as a full page.
 *
 * The page loads the project and hands it to `EquipmentAcceptancePanel`; the
 * panel owns the session (date, marks, draft) and navigates back here through
 * its `onDone`/`onCancel` callbacks.
 */
export default function ProjectAcceptancePage() {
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

  const status = statusMap[project.status] ?? {
    label: project.status,
    variant: 'outline' as const,
  };

  return (
    <div className="h-full flex flex-col gap-4">
      <div className="shrink-0 flex flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="w-fit -ml-2 h-6 text-xs text-muted-foreground"
          onClick={goBack}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">Приёмка оборудования</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{project.name}</span>
          <Badge variant={status.variant} className="text-xs">
            {status.label}
          </Badge>
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <EquipmentAcceptancePanel project={project} onDone={goBack} onCancel={goBack} />
      </div>
    </div>
  );
}
