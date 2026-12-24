import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { queryKeys } from '@/lib/queryKeys';
import { projectsService } from '../../../services/projects';
import { ShipmentEquipmentEditor } from '../components/ShipmentEquipmentEditor';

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

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex shrink-0 flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
          data-testid="new-shipment-back"
          onClick={() => navigate(`/projects/${project.id}`)}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
        </Button>
      </div>

      <div className="min-h-0 flex-1">
        <ShipmentEquipmentEditor
          mode="create"
          project={project}
          onDone={(shipment) => navigate(`/projects/${project.id}/shipments/${shipment.id}`)}
        />
      </div>
    </div>
  );
}
