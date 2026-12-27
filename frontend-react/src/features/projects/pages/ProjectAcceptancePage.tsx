import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { EquipmentAcceptancePanel } from '../components/EquipmentAcceptancePanel';
import { ShipmentInlineHeader } from '../components/ShipmentInlineHeader';
import { useSelectedShipment } from '../hooks/useSelectedShipment';
import { useShipmentHeaderEditor } from '../hooks/useShipmentHeaderEditor';
import type { Project, ShipmentSummary } from '../../../types/project';
import type { ShipmentWithBookings } from '../../../types/shipment';
import { validateShipmentHeaderPeriod } from '../utils/shipmentHeader';

const noop = async () => {};

function AcceptanceHeaderFallback({
  project,
  shipment,
}: {
  project: Project;
  shipment: ShipmentSummary;
}) {
  return (
    <ShipmentInlineHeader
      title="Приёмка оборудования"
      projectName={project.name}
      headerTestId="acceptance-header-fallback"
      leftTestId="acceptance-page-meta"
      name={{
        value: shipment.name,
        onSave: noop,
        disabled: true,
      }}
      contact={{
        open: false,
        onOpenChange: () => {},
        selectedId: shipment.contact_client_id ?? null,
        selectedName: shipment.contact_client_name,
        onSelect: () => {},
        disabled: true,
      }}
      period={{
        start: shipment.start_date,
        end: shipment.end_date,
        onSave: noop,
        validate: validateShipmentHeaderPeriod,
        disabled: true,
      }}
      notes={{
        value: '',
        onSave: noop,
        disabled: true,
        emptyText: '—',
      }}
    />
  );
}

function AcceptanceHeader({
  project,
  shipment,
}: {
  project: Project;
  shipment: ShipmentWithBookings;
}) {
  const header = useShipmentHeaderEditor({ projectId: project.id, shipment });

  return (
    <ShipmentInlineHeader
      title="Приёмка оборудования"
      projectName={project.name}
      headerTestId="acceptance-header"
      leftTestId="acceptance-page-meta"
      name={{
        value: header.name,
        onSave: header.saveName,
        disabled: header.isFieldSaving('name'),
        onInvalid: (message) => toast.error(message),
      }}
      contact={{
        open: header.clientOpen,
        onOpenChange: header.setClientOpen,
        clients: header.activeClients,
        selectedId: header.contactId,
        selectedName: header.selectedClientName,
        onSelect: header.selectClient,
        loading: header.clientsFetching,
        error: header.clientsLoadFailed,
        onRetry: () => void header.refetchClients(),
        saving: header.isFieldSaving('contact'),
        disabled: header.isFieldSaving('contact'),
      }}
      period={{
        start: header.period.start,
        end: header.period.end,
        onSave: header.savePeriod,
        validate: header.validatePeriod,
        disabled: !header.datesEditable || header.isFieldSaving('period'),
        locked: !header.datesEditable,
      }}
      notes={{
        value: header.notes,
        onSave: header.saveNotes,
        disabled: header.isFieldSaving('notes'),
      }}
      conflicts={header.periodConflicts}
      bookings={header.bookings}
    />
  );
}

/**
 * Acceptance of equipment of a selected shipment as a full page.
 *
 * Nested routes use the shipment id from the URL; the legacy
 * `/projects/:id/acceptance` route resolves shipment number 1 among
 * non-deleted shipments and shows "not found" when it is absent.
 */
export default function ProjectAcceptancePage() {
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

        {shipmentDetail ? (
          <AcceptanceHeader
            key={shipmentDetail.id}
            project={project}
            shipment={shipmentDetail}
          />
        ) : (
          <AcceptanceHeaderFallback project={project} shipment={shipment} />
        )}
      </div>

      <div className="min-h-0 flex-1">
        {shipmentError ? (
          <div className="p-8 text-center text-destructive" data-testid="acceptance-shipment-error">
            Ошибка загрузки отгрузки
          </div>
        ) : isShipmentLoading || !shipmentDetail ? (
          <div
            className="p-8 text-center text-muted-foreground"
            data-testid="acceptance-shipment-loading"
          >
            Загрузка отгрузки...
          </div>
        ) : (
          <EquipmentAcceptancePanel
            project={project}
            shipment={shipmentDetail}
            onDone={goBack}
            onCancel={goBack}
          />
        )}
      </div>
    </div>
  );
}
