import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { queryKeys } from '@/lib/queryKeys';
import { clientsService } from '../../../services/clients';
import { shipmentsService } from '../../../services/shipments';
import { ClientStatus } from '../../../types/client';
import type {
  ShipmentBooking,
  ShipmentDateConflict,
  ShipmentUpdate,
  ShipmentWithBookings
} from '../../../types/shipment';
import type { ClientOption } from '../components/ClientCombobox';
import {
  invalidateShipmentHeaderCaches,
  sameShipmentPeriod,
  shipmentHeaderErrorMessage,
  validateShipmentHeaderPeriod
} from '../utils/shipmentHeader';
import { isShipmentMutableStatus } from '../utils/statusPresentation';

export type ShipmentHeaderField = 'name' | 'notes' | 'contact' | 'period';

export interface UseShipmentHeaderEditorOptions {
  projectId: number;
  /** Server-confirmed shipment of the current page. */
  shipment: ShipmentWithBookings;
}

export interface ShipmentHeaderEditorState {
  name: string;
  notes: string;
  period: { start: string | null; end: string | null };
  contactId: number | null;
  selectedClientName?: string;
  bookings: ShipmentBooking[];
  periodConflicts: ShipmentDateConflict[];
  datesEditable: boolean;
  isFieldSaving: (field: ShipmentHeaderField) => boolean;
  clientOpen: boolean;
  setClientOpen: (open: boolean) => void;
  activeClients?: ClientOption[];
  clientsFetching: boolean;
  clientsLoadFailed: boolean;
  refetchClients: () => Promise<unknown>;
  saveName: (nextName: string) => Promise<void>;
  saveNotes: (nextNotes: string) => Promise<void>;
  selectClient: (client: ClientOption) => void;
  savePeriod: (start: string | null, end: string | null) => Promise<void>;
  validatePeriod: (start: string | null, end: string | null) => string | null;
}

/**
 * Inline header editing for the acceptance page. Mirrors the add-equipment
 * header contract: PATCH only the changed field, serialize PATCHes, roll back
 * the field on error, invalidate AD-16 caches and freeze dates for
 * COMPLETED/CANCELLED shipments while keeping name/contact/notes editable.
 */
export function useShipmentHeaderEditor({
  projectId,
  shipment
}: UseShipmentHeaderEditorOptions): ShipmentHeaderEditorState {
  const queryClient = useQueryClient();
  const shipmentId = shipment.id;

  const [savedName, setSavedName] = useState(() => shipment.name ?? '');
  const [name, setName] = useState(() => shipment.name ?? '');
  const [savedNotes, setSavedNotes] = useState(() => shipment.notes ?? '');
  const [notes, setNotes] = useState(() => shipment.notes ?? '');
  const [savedPeriod, setSavedPeriod] = useState(() => ({
    start: shipment.start_date ?? null,
    end: shipment.end_date ?? null
  }));
  const [period, setPeriod] = useState(() => ({
    start: shipment.start_date ?? null,
    end: shipment.end_date ?? null
  }));
  const [savedContactId, setSavedContactId] = useState<number | null>(
    () => shipment.contact_client_id ?? null
  );
  const [savedContactName, setSavedContactName] = useState<string | undefined>(
    () => shipment.contact_client_name
  );
  const [contactId, setContactId] = useState<number | null>(
    () => shipment.contact_client_id ?? null
  );
  const [status, setStatus] = useState(() => shipment.status);
  const [bookings, setBookings] = useState<ShipmentBooking[]>(
    () => shipment.bookings ?? []
  );
  const [clientOpen, setClientOpen] = useState(false);
  const [periodConflicts, setPeriodConflicts] = useState<ShipmentDateConflict[]>([]);
  const [savingFields, setSavingFields] = useState<Set<ShipmentHeaderField>>(
    () => new Set()
  );
  const patchChainRef = useRef<Promise<void>>(Promise.resolve());
  const activeShipmentIdRef = useRef(shipmentId);

  const {
    data: activeClients,
    isError: clientsLoadFailed,
    isFetching: clientsFetching,
    refetch: refetchClients
  } = useQuery({
    queryKey: queryKeys.clients.active(),
    queryFn: async () => {
      const all = await clientsService.getAll();
      return all.filter((client) => client.status === ClientStatus.ACTIVE);
    },
    enabled: clientOpen
  });

  const selectedClientName =
    activeClients?.find((client) => client.id === contactId)?.name ??
    (contactId !== null && contactId === savedContactId && savedContactName
      ? savedContactName
      : undefined) ??
    (contactId !== null ? `Клиент #${contactId}` : undefined);

  const datesEditable = isShipmentMutableStatus(status);
  const isFieldSaving = (field: ShipmentHeaderField) => savingFields.has(field);

  const markFieldSaving = (field: ShipmentHeaderField, pending: boolean) => {
    setSavingFields((current) => {
      const next = new Set(current);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  // The parent shipment may refresh after a PATCH or an invalidation; keep the
  // server mirror in sync without overwriting an actively edited draft.
  const lastSyncedShipmentRef = useRef<ShipmentWithBookings | null>(null);
  useEffect(() => {
    const previous = lastSyncedShipmentRef.current;
    if (shipment === previous) return;
    lastSyncedShipmentRef.current = shipment;
    activeShipmentIdRef.current = shipment.id;
    const nextName = shipment.name ?? '';
    const nextNotes = shipment.notes ?? '';
    const nextPeriod = {
      start: shipment.start_date ?? null,
      end: shipment.end_date ?? null
    };
    const nextContactId = shipment.contact_client_id ?? null;

    setStatus(shipment.status);
    setBookings(shipment.bookings ?? []);
    setSavedName(nextName);
    setSavedNotes(nextNotes);
    setSavedPeriod(nextPeriod);
    setSavedContactId(nextContactId);
    setSavedContactName(shipment.contact_client_name);

    if (!previous || previous.id !== shipment.id) {
      // A different shipment: drop all transient UI state of the old one so
      // conflicts, saving flags and open popovers never leak across routes.
      setName(nextName);
      setNotes(nextNotes);
      setPeriod(nextPeriod);
      setContactId(nextContactId);
      setClientOpen(false);
      setPeriodConflicts([]);
      setSavingFields(new Set());
      patchChainRef.current = Promise.resolve();
      return;
    }

    if (name === savedName) setName(nextName);
    if (notes === savedNotes) setNotes(nextNotes);
    if (sameShipmentPeriod(period.start, period.end, savedPeriod.start, savedPeriod.end)) {
      setPeriod(nextPeriod);
    }
    if (contactId === savedContactId) setContactId(nextContactId);
  }, [
    shipment,
    contactId,
    name,
    notes,
    period,
    savedContactId,
    savedName,
    savedNotes,
    savedPeriod
  ]);

  /** Header PATCHes are serialized through one queue (AD-19). */
  const runSerializedPatch = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = patchChainRef.current.then(task);
    patchChainRef.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const patchShipment = (payload: ShipmentUpdate): Promise<ShipmentWithBookings> =>
    runSerializedPatch(() => shipmentsService.update(projectId, shipmentId, payload));

  const shipmentEquipmentIds = (updated?: ShipmentWithBookings): Set<number> =>
    new Set<number>([
      ...bookings.map((booking) => booking.equipment_id),
      ...(updated?.bookings ?? []).map((booking) => booking.equipment_id)
    ]);

  const applyServerFields = (updated?: ShipmentWithBookings) => {
    if (!updated) return;
    if (activeShipmentIdRef.current === shipmentId) {
      if (updated.status) setStatus(updated.status);
      if (Array.isArray(updated.bookings)) setBookings(updated.bookings);
    }
    const current = queryClient.getQueryData<ShipmentWithBookings>(
      queryKeys.shipment.detail(projectId, shipmentId)
    );
    queryClient.setQueryData(queryKeys.shipment.detail(projectId, shipmentId), {
      ...(current ?? shipment),
      ...updated,
      bookings: updated.bookings ?? current?.bookings ?? shipment.bookings ?? [],
      date_conflicts: updated.date_conflicts ?? []
    });
  };

  const invalidateAfterPatch = async (updated?: ShipmentWithBookings) => {
    await invalidateShipmentHeaderCaches(
      queryClient,
      projectId,
      shipmentId,
      shipmentEquipmentIds(updated)
    );
  };

  const saveName = async (nextName: string) => {
    if (isFieldSaving('name')) return;
    const requestShipmentId = shipmentId;
    markFieldSaving('name', true);
    try {
      const updated = await patchShipment({ name: nextName });
      const serverName = updated?.name ?? nextName;
      if (activeShipmentIdRef.current === requestShipmentId) {
        setSavedName(serverName);
        setName(serverName);
      }
      applyServerFields(updated);
      await invalidateAfterPatch(updated);
    } catch (error) {
      if (activeShipmentIdRef.current === requestShipmentId) {
        setName(savedName);
        toast.error(shipmentHeaderErrorMessage(error));
        console.error(error);
      }
    } finally {
      if (activeShipmentIdRef.current === requestShipmentId) {
        markFieldSaving('name', false);
      }
    }
  };

  const saveNotes = async (nextNotes: string) => {
    if (isFieldSaving('notes')) return;
    const requestShipmentId = shipmentId;
    markFieldSaving('notes', true);
    try {
      const updated = await patchShipment({ notes: nextNotes });
      const serverNotes = updated?.notes ?? nextNotes;
      if (activeShipmentIdRef.current === requestShipmentId) {
        setSavedNotes(serverNotes);
        setNotes(serverNotes);
      }
      applyServerFields(updated);
      await invalidateAfterPatch(updated);
    } catch (error) {
      if (activeShipmentIdRef.current === requestShipmentId) {
        setNotes(savedNotes);
        toast.error(shipmentHeaderErrorMessage(error));
        console.error(error);
      }
    } finally {
      if (activeShipmentIdRef.current === requestShipmentId) {
        markFieldSaving('notes', false);
      }
    }
  };

  const saveContact = async (nextId: number, nextName: string) => {
    if (isFieldSaving('contact')) return;
    const requestShipmentId = shipmentId;
    markFieldSaving('contact', true);
    try {
      const updated = await patchShipment({ contact_client_id: nextId });
      const serverId = updated?.contact_client_id ?? nextId;
      const serverName = updated?.contact_client_name ?? nextName;
      if (activeShipmentIdRef.current === requestShipmentId) {
        setSavedContactId(serverId);
        setSavedContactName(serverName);
        setContactId(serverId);
      }
      applyServerFields(updated);
      await invalidateAfterPatch(updated);
    } catch (error) {
      if (activeShipmentIdRef.current === requestShipmentId) {
        setContactId(savedContactId);
        toast.error(shipmentHeaderErrorMessage(error));
        console.error(error);
      }
    } finally {
      if (activeShipmentIdRef.current === requestShipmentId) {
        markFieldSaving('contact', false);
      }
    }
  };

  const savePeriod = async (nextStart: string | null, nextEnd: string | null) => {
    if (!nextStart || !nextEnd) return;
    if (!isShipmentMutableStatus(status)) {
      const message = 'Даты завершённой или отменённой отгрузки изменить нельзя';
      toast.error(message);
      throw new Error(message);
    }
    if (isFieldSaving('period')) return;
    const requestShipmentId = shipmentId;
    markFieldSaving('period', true);
    setPeriod({ start: nextStart, end: nextEnd });
    try {
      const updated = await patchShipment({
        start_date: nextStart,
        end_date: nextEnd
      });
      const serverStart = updated?.start_date ?? nextStart;
      const serverEnd = updated?.end_date ?? nextEnd;
      if (activeShipmentIdRef.current === requestShipmentId) {
        setSavedPeriod({ start: serverStart, end: serverEnd });
        setPeriod({ start: serverStart, end: serverEnd });
      }
      applyServerFields(updated);
      const conflicts = updated?.date_conflicts ?? [];
      if (activeShipmentIdRef.current === requestShipmentId) {
        setPeriodConflicts(conflicts);
      }
      await invalidateAfterPatch(updated);
      if (
        conflicts.length > 0 &&
        activeShipmentIdRef.current === requestShipmentId
      ) {
        toast.warning('Период обновлён, но часть позиций сохранена с прежними датами');
      }
    } catch (error) {
      if (activeShipmentIdRef.current === requestShipmentId) {
        setPeriod(savedPeriod);
        toast.error(shipmentHeaderErrorMessage(error));
        console.error(error);
      }
      // Let InlinePeriodPicker reset its draft and keep the popover open.
      throw error;
    } finally {
      if (activeShipmentIdRef.current === requestShipmentId) {
        markFieldSaving('period', false);
      }
    }
  };

  const selectClient = (client: ClientOption) => {
    setClientOpen(false);
    if (isFieldSaving('contact')) return;
    if (client.id === savedContactId) {
      setContactId(client.id);
      return;
    }
    setContactId(client.id);
    void saveContact(client.id, client.name);
  };

  return {
    name,
    notes,
    period,
    contactId,
    selectedClientName,
    bookings,
    periodConflicts,
    datesEditable,
    isFieldSaving,
    clientOpen,
    setClientOpen,
    activeClients,
    clientsFetching,
    clientsLoadFailed,
    refetchClients,
    saveName,
    saveNotes,
    selectClient,
    savePeriod,
    validatePeriod: validateShipmentHeaderPeriod
  };
}
