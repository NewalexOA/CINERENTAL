import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';

import { projectsService } from '../../../services/projects';
import { queryKeys } from '@/lib/queryKeys';
import { shipmentsService } from '../../../services/shipments';
import { Project, ShipmentStatus, ShipmentSummary } from '../../../types/project';
import type { ShipmentWithBookings } from '../../../types/shipment';

/**
 * Select the shipment addressed by the route.
 *
 * A nested route uses its `shipmentId`; the legacy routes resolve shipment
 * number 1 among the non-deleted shipments embedded in the project response
 * and never fall back to another shipment.
 */
export function selectShipment(
  project: Project | undefined,
  requestedShipmentId: number | null,
): ShipmentSummary | undefined {
  if (!project) return undefined;
  if (requestedShipmentId !== null) {
    return project.shipments?.find((item) => item.id === requestedShipmentId);
  }
  return project.shipments?.find((item) => item.number === 1);
}

export interface SelectedShipmentState {
  projectId: number;
  project: Project | undefined;
  shipment: ShipmentSummary | undefined;
  shipmentDetail: ShipmentWithBookings | undefined;
  /** Status of the selected shipment: detail value when loaded, else summary. */
  shipmentStatus: ShipmentStatus | undefined;
  isProjectLoading: boolean;
  projectError: unknown;
  isShipmentLoading: boolean;
  shipmentError: unknown;
}

/**
 * Share the route params, project query, shipment selection and shipment
 * detail query between the shipment-scoped acceptance and add-equipment pages.
 */
export function useSelectedShipment(): SelectedShipmentState {
  const { id, shipmentId } = useParams<{ id: string; shipmentId?: string }>();
  const projectId = Number(id);
  const requestedShipmentId = shipmentId !== undefined ? Number(shipmentId) : null;

  const {
    data: project,
    isLoading: isProjectLoading,
    error: projectError,
  } = useQuery({
    queryKey: queryKeys.project.detail(projectId),
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  const shipment = useMemo(
    () => selectShipment(project, requestedShipmentId),
    [project, requestedShipmentId],
  );

  const {
    data: shipmentDetail,
    isLoading: isShipmentLoading,
    error: shipmentError,
  } = useQuery({
    queryKey: queryKeys.shipment.detail(projectId, shipment?.id),
    queryFn: () => shipmentsService.getById(projectId, shipment!.id),
    enabled: shipment !== undefined && Number.isFinite(projectId) && projectId > 0,
  });

  return {
    projectId,
    project,
    shipment,
    shipmentDetail,
    shipmentStatus: shipmentDetail?.status ?? shipment?.status,
    isProjectLoading,
    projectError,
    isShipmentLoading,
    shipmentError,
  };
}
