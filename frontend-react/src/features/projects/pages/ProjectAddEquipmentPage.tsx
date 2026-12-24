import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { AddEquipmentPanel } from '../components/AddEquipmentPanel';
import { useSelectedShipment } from '../hooks/useSelectedShipment';

/**
 * Equipment staging as a full page for a selected shipment.
 *
 * The unified editor owns the header, fields, cart, PATCH controller and cache
 * invalidation (AD-18); the page only selects the shipment, renders navigation
 * states and hands the completion callback over.
 *
 * Nested routes use the shipment id from the URL; the legacy
 * `/projects/:id/add-equipment` route resolves shipment number 1 among
 * non-deleted shipments and shows "not found" when it is absent.
 */
export default function ProjectAddEquipmentPage() {
  const navigate = useNavigate();
  const {
    projectId,
    project,
    shipment,
    shipmentDetail,
    isProjectLoading,
    projectError,
    isShipmentLoading,
    shipmentError,
  } = useSelectedShipment();

  const goBack = useCallback(() => {
    if (shipment) {
      navigate(`/projects/${projectId}/shipments/${shipment.id}`);
      return;
    }
    navigate(`/projects/${projectId}`);
  }, [navigate, projectId, shipment]);

  if (isProjectLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  }
  if (projectError || !project) {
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
      </div>

      <div className="min-h-0 flex-1">
        {shipmentError ? (
          <div className="p-8 text-center text-destructive" data-testid="add-equipment-shipment-error">
            Ошибка загрузки отгрузки
          </div>
        ) : isShipmentLoading || !shipmentDetail ? (
          <div
            className="p-8 text-center text-muted-foreground"
            data-testid="add-equipment-shipment-loading"
          >
            Загрузка отгрузки...
          </div>
        ) : (
          <AddEquipmentPanel project={project} shipment={shipmentDetail} onDone={goBack} />
        )}
      </div>
    </div>
  );
}
