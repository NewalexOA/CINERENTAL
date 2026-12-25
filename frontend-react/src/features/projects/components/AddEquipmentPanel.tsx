import { Project } from '../../../types/project';
import type { ShipmentWithBookings } from '../../../types/shipment';
import { ShipmentEquipmentEditor } from './ShipmentEquipmentEditor';

export interface AddEquipmentPanelProps {
  project: Project;
  /** The selected shipment with its positions that receives the equipment. */
  shipment: ShipmentWithBookings;
  /** Called after the whole cart has been added and the page should close. */
  onDone: () => void;
}

/**
 * Backwards-compatible add-mode entry point: the unified shipment equipment
 * editor owns the header, cart and scan mechanics (AD-18).
 */
export function AddEquipmentPanel({ project, shipment, onDone }: AddEquipmentPanelProps) {
  return (
    <ShipmentEquipmentEditor
      mode="add"
      project={project}
      shipment={shipment}
      onDone={onDone}
    />
  );
}
