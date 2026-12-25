import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DateRange } from 'react-day-picker';
import { isSameMinute, parseISO } from 'date-fns';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  Info,
  Loader2,
  Minus,
  PackageOpen,
  Plus,
  QrCode,
  Trash2,
  X
} from 'lucide-react';

import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../../components/ui/command';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { Hint } from '../../../components/ui/hint';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import { Textarea } from '../../../components/ui/textarea';
import { cn } from '../../../lib/utils';
import { queryKeys } from '@/lib/queryKeys';
import { Link } from 'react-router-dom';

import { ClientStatus } from '../../../types/client';
import { Equipment } from '../../../types/equipment';
import { Project, ShipmentStatus } from '../../../types/project';
import type {
  ShipmentBooking,
  ShipmentCreate,
  ShipmentDateConflict,
  ShipmentUpdate,
  ShipmentWithBookings
} from '../../../types/shipment';
import { clientsService } from '../../../services/clients';
import { equipmentService } from '../../../services/equipment';
import { bookingsService } from '../../../services/bookings';
import { shipmentsService } from '../../../services/shipments';
import { EquipmentPicker } from '../../equipment/components/EquipmentPicker';
import { useGlobalScanCapture } from '../hooks/useGlobalScanCapture';
import { ProjectScanBar } from './ProjectScanBar';

import {
  AddToCartOutcome,
  CartEntry,
  MAX_CART_ITEMS,
  MAX_QUANTITY_PER_ITEM,
  addToCart,
  cartTotalUnits,
  isSerialized,
  removeFromCart,
  setCartDates,
  setCartQuantity
} from '../utils/equipmentCart';
import { addEquipmentBatchToProject } from '../utils/addEquipmentBatch';
import {
  cartBreakdown,
  formatPeriod,
  positionsGenitive,
  positionsWord
} from '../utils/addEquipmentSummary';
import {
  getShipmentStatusPresentation,
  isShipmentMutableStatus
} from '../utils/statusPresentation';

export interface CreateShipmentEditorProps {
  mode: 'create';
  project: Project;
  /** Called after the shipment was created and its caches were invalidated. */
  onDone: (shipment: ShipmentWithBookings) => void;
}

export interface AddShipmentEditorProps {
  mode: 'add';
  project: Project;
  /** The selected shipment with its positions that receives the equipment. */
  shipment: ShipmentWithBookings;
  /** Called after the whole cart has been added and the page should close. */
  onDone: () => void;
}

export type ShipmentEquipmentEditorProps =
  | CreateShipmentEditorProps
  | AddShipmentEditorProps;

interface ShipmentPeriod {
  start: string | null;
  end: string | null;
}

const MIN_PERIOD_MS = 60 * 60 * 1000;
const MAX_PERIOD_MS = 365 * 24 * 60 * 60 * 1000;

function defaultShipmentName(project: Project): string {
  const highestExistingNumber = Math.max(
    0,
    ...(project.shipments ?? []).map((shipment) => shipment.number)
  );
  const nextNumber = project.next_shipment_number ?? highestExistingNumber + 1;
  return `Отгрузка №${nextNumber}`;
}

function previewCreateStatus(period: ShipmentPeriod): ShipmentStatus {
  if (!period.start || !period.end) return ShipmentStatus.BOOKED;
  const start = parseISO(period.start);
  const end = parseISO(period.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return ShipmentStatus.BOOKED;
  }
  const now = new Date();
  if (now < start) return ShipmentStatus.BOOKED;
  if (now >= end) return ShipmentStatus.OVERDUE;
  return ShipmentStatus.ACTIVE;
}

function isValidPeriodRange(
  start: string | null | undefined,
  end: string | null | undefined
): boolean {
  if (!start || !end) return false;
  const startDate = parseISO(start);
  const endDate = parseISO(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return false;
  const duration = endDate.getTime() - startDate.getTime();
  return duration >= MIN_PERIOD_MS && duration <= MAX_PERIOD_MS;
}

/** Period equality at minute precision, matching the shipment PATCH rule (AD-5). */
function samePeriod(
  startA: string | null | undefined,
  endA: string | null | undefined,
  startB: string | null | undefined,
  endB: string | null | undefined
): boolean {
  if (!startA || !endA || !startB || !endB) {
    return (startA ?? null) === (startB ?? null) && (endA ?? null) === (endB ?? null);
  }
  const fromA = parseISO(startA);
  const toA = parseISO(endA);
  const fromB = parseISO(startB);
  const toB = parseISO(endB);
  if (
    Number.isNaN(fromA.getTime()) ||
    Number.isNaN(toA.getTime()) ||
    Number.isNaN(fromB.getTime()) ||
    Number.isNaN(toB.getTime())
  ) {
    return false;
  }
  return isSameMinute(fromA, fromB) && isSameMinute(toA, toB);
}

type HeaderField = 'name' | 'notes' | 'contact' | 'period';

const HEADER_SCAN_IGNORE_IDS = new Set(['shipment-name', 'shipment-notes']);

function shouldIgnoreHeaderScan(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && HEADER_SCAN_IGNORE_IDS.has(target.id);
}

const DATE_CONFLICT_REASON_LABELS: Record<string, string> = {
  equipment_unavailable: 'Оборудование недоступно на выбранный период'
};

function conflictReasonLabel(reason: string): string {
  return DATE_CONFLICT_REASON_LABELS[reason] ?? reason;
}

function SavingIndicator({ testId }: { testId: string }) {
  return (
    <span
      role="status"
      data-testid={testId}
      className="inline-flex items-center gap-1 text-[0.6875rem] text-muted-foreground"
    >
      <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
      Сохранение…
    </span>
  );
}

/** Effective booking dates of a cart row, or null when they are incomplete/invalid. */
function resolveEntryPeriod(
  entry: CartEntry,
  projectStart: string | null,
  projectEnd: string | null
): ShipmentPeriod | null {
  if (entry.use_project_dates) {
    return isValidPeriodRange(projectStart, projectEnd)
      ? { start: projectStart, end: projectEnd }
      : null;
  }
  if (!entry.custom_start || !entry.custom_end) return null;
  return isValidPeriodRange(entry.custom_start, entry.custom_end)
    ? { start: entry.custom_start, end: entry.custom_end }
    : null;
}

function isEntryValid(
  entry: CartEntry,
  projectStart: string | null,
  projectEnd: string | null
): boolean {
  if (!Number.isInteger(entry.quantity) || entry.quantity < 1) return false;
  if (isSerialized(entry) ? entry.quantity !== 1 : entry.quantity > MAX_QUANTITY_PER_ITEM) {
    return false;
  }
  return resolveEntryPeriod(entry, projectStart, projectEnd) !== null;
}

/** The last scan or row preview, kept on screen until the next one or «×». */
interface ScanFeedback {
  kind: 'success' | 'info' | 'error' | 'preview';
  code: string;
  title: string;
  equipment?: Equipment;
  quantity?: number;
}

interface LastResult {
  total: number;
  successCount: number;
  addedNames: string[];
}

/** Toast text per cart outcome, so scanning gives immediate feedback. */
function reportOutcome(outcome: AddToCartOutcome, name: string) {
  switch (outcome) {
    case 'added':
      toast.success(`Добавлено в корзину: ${name}`, { duration: 2000 });
      break;
    case 'incremented':
      toast.success(`Количество увеличено: ${name}`, { duration: 2000 });
      break;
    case 'serialized_already_in_cart':
      toast.info(`${name} уже в корзине — серийное оборудование добавляется один раз`);
      break;
    case 'item_limit_reached':
      toast.warning(`В корзине уже ${MAX_CART_ITEMS} позиций — больше добавить нельзя`);
      break;
    case 'quantity_limit_reached':
      toast.warning(`Для «${name}» достигнут предел ${MAX_QUANTITY_PER_ITEM} шт.`);
      break;
  }
}

function feedbackForOutcome(
  outcome: AddToCartOutcome,
  equipment: Equipment,
  entries: CartEntry[]
): ScanFeedback {
  const quantity = entries.find((entry) => entry.equipment_id === equipment.id)?.quantity ?? 1;

  switch (outcome) {
    case 'added':
      return {
        kind: 'success',
        code: equipment.barcode,
        title: `Добавлено в корзину: ${equipment.name}`,
        equipment,
        quantity
      };
    case 'incremented':
      return {
        kind: 'success',
        code: equipment.barcode,
        title: `Количество увеличено: ${equipment.name}`,
        equipment,
        quantity
      };
    case 'serialized_already_in_cart':
      return {
        kind: 'info',
        code: equipment.barcode,
        title: `Уже в корзине: ${equipment.name}`,
        equipment,
        quantity
      };
    case 'item_limit_reached':
      return {
        kind: 'error',
        code: equipment.barcode,
        title: `В корзине уже ${MAX_CART_ITEMS} позиций — больше добавить нельзя`,
        equipment
      };
    case 'quantity_limit_reached':
      return {
        kind: 'error',
        code: equipment.barcode,
        title: `Для «${equipment.name}» достигнут предел ${MAX_QUANTITY_PER_ITEM} шт.`,
        equipment,
        quantity
      };
  }
}

interface CartItemRowProps {
  entry: CartEntry;
  projectPeriod: string;
  error?: string;
  highlighted: boolean;
  /** The batch is being submitted: every date control is frozen. */
  disabled: boolean;
  onQuantity: (equipmentId: number, quantity: number) => void;
  onRemove: (equipmentId: number) => void;
  onToggleProjectDates: (equipmentId: number, useProjectDates: boolean) => void;
  onSetRange: (equipmentId: number, range: DateRange | undefined) => void;
  onUseCustomDates: (equipmentId: number) => void;
}

function CartItemRow({
  entry,
  projectPeriod,
  error,
  highlighted,
  disabled,
  onQuantity,
  onRemove,
  onToggleProjectDates,
  onSetRange,
  onUseCustomDates
}: CartItemRowProps) {
  const serialized = isSerialized(entry);

  return (
    <>
      <TableRow
        data-testid={`cart-item-${entry.equipment_id}`}
        data-cart-focus={entry.equipment_id}
        tabIndex={-1}
        className={cn(
          'align-top',
          error && 'bg-destructive-subtle/40 shadow-[inset_3px_0_0_hsl(var(--destructive))]',
          highlighted && 'bg-success-subtle/50 hover:bg-success-subtle/50'
        )}
      >
        <TableCell className="py-1.5 pr-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold leading-snug" title={entry.name}>
              {entry.name}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[0.625rem] leading-snug text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <QrCode aria-hidden="true" className="h-3 w-3 shrink-0" />
                <span className="break-all">{entry.barcode}</span>
              </span>
              {entry.serial_number && (
                <span className="break-all">S/N {entry.serial_number}</span>
              )}
              {entry.category_name && <span className="break-words">{entry.category_name}</span>}
            </div>
          </div>
        </TableCell>

        <TableCell className="py-1.5 pr-1">
          {serialized ? (
            <span className="text-[0.625rem] text-muted-foreground">1 шт.</span>
          ) : (
            <div className="flex items-center gap-0.5">
              <Button
                size="icon"
                variant="outline"
                className="h-6 w-6"
                aria-label={`Уменьшить количество: ${entry.name}`}
                onClick={() => onQuantity(entry.equipment_id, entry.quantity - 1)}
              >
                <Minus className="h-3 w-3" />
              </Button>
              <span className="w-5 text-center text-xs">{entry.quantity}</span>
              <Button
                size="icon"
                variant="outline"
                className="h-6 w-6"
                aria-label={`Увеличить количество: ${entry.name}`}
                disabled={entry.quantity >= MAX_QUANTITY_PER_ITEM}
                onClick={() => onQuantity(entry.equipment_id, entry.quantity + 1)}
              >
                <Plus className="h-3 w-3" />
              </Button>
            </div>
          )}
        </TableCell>

        <TableCell className="py-1.5 pr-1">
          <div className="flex items-center gap-1.5 text-[0.625rem] text-muted-foreground">
            <Checkbox
              checked={entry.use_project_dates}
              aria-label={`Даты отгрузки для ${entry.name}`}
              onCheckedChange={(checked) =>
                onToggleProjectDates(entry.equipment_id, checked === true)
              }
            />
            <span
              title={
                entry.use_project_dates ? `Даты отгрузки · ${projectPeriod}` : 'Свои даты'
              }
            >
              {entry.use_project_dates ? 'Отгрузка' : 'Свои'}
            </span>
            {!entry.use_project_dates && (
              <Hint label={`Даты бронирования для ${entry.name}`}>
                Позиция будет забронирована только на выбранный период, а не на весь
                период отгрузки.
              </Hint>
            )}
          </div>
        </TableCell>

        <TableCell className="py-1.5 pl-0 pr-0">
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-destructive"
            aria-label={`Удалить позицию: ${entry.name}`}
            onClick={() => onRemove(entry.equipment_id)}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </TableCell>
      </TableRow>

      {!entry.use_project_dates && (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={4} className="pb-2 pt-0">
            <DateTimeRangePicker
              className="w-full"
              disabled={disabled}
              date={
                entry.custom_start && entry.custom_end
                  ? {
                      from: new Date(entry.custom_start),
                      to: new Date(entry.custom_end)
                    }
                  : undefined
              }
              setDate={(range) => onSetRange(entry.equipment_id, range)}
            />
          </TableCell>
        </TableRow>
      )}

      {error && (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={4} className="pb-2 pt-0">
            <div className="flex items-start gap-1.5 text-[0.65625rem] leading-snug text-destructive-subtle-foreground">
              <AlertTriangle aria-hidden="true" className="mt-px h-3 w-3 shrink-0" />
              <span>{error}</span>
            </div>
            <div className="mt-1.5 flex gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="h-6 text-[0.625rem]"
                onClick={() => onUseCustomDates(entry.equipment_id)}
              >
                Изменить даты
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 text-[0.625rem]"
                onClick={() => onRemove(entry.equipment_id)}
              >
                Удалить
              </Button>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

interface ScanResultStripProps {
  feedback: ScanFeedback;
  projectPeriod: string;
  canShowInCart: boolean;
  onAdd: () => void;
  onShowInCart: () => void;
  onClose: () => void;
}

function ScanResultStrip({
  feedback,
  projectPeriod,
  canShowInCart,
  onAdd,
  onShowInCart,
  onClose
}: ScanResultStripProps) {
  const isError = feedback.kind === 'error';
  const isPreview = feedback.kind === 'preview';
  const Icon = isError ? AlertTriangle : isPreview ? Info : CheckCircle2;
  const description = feedback.equipment?.description?.trim() ?? '';

  // The equipment name inside the status sentence links to its own page.
  const equipmentName = feedback.equipment?.name ?? '';
  const nameAt = equipmentName ? feedback.title.indexOf(equipmentName) : -1;
  const titleNode =
    nameAt >= 0 ? (
      <>
        {feedback.title.slice(0, nameAt)}
        <Link
          to={`/equipment/${feedback.equipment!.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {equipmentName}
        </Link>
        {feedback.title.slice(nameAt + equipmentName.length)}
      </>
    ) : (
      feedback.title
    );

  return (
    <div
      data-testid="scan-result-strip"
      aria-live="polite"
      className="shrink-0 overflow-hidden rounded-[10px] border bg-card shadow-[0_0_0_3px_rgba(0,0,0,0.03)]"
    >
      <div className="flex items-start gap-3 border-b px-3.5 py-3">
        <div
          className={cn(
            'flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg',
            isError
              ? 'bg-destructive-subtle text-destructive-subtle-foreground'
              : isPreview
                ? 'bg-muted text-muted-foreground'
                : 'bg-success-subtle text-success-subtle-foreground'
          )}
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-tight">
            {titleNode}
            {feedback.quantity ? (
              <Badge variant="secondary" className="text-[0.625rem]">
                {feedback.quantity} шт.
              </Badge>
            ) : null}
          </div>
          <div className="mt-1 break-all text-[0.6875rem] leading-snug text-muted-foreground">
            <code className="font-mono">{feedback.code}</code>
            {feedback.equipment?.serial_number
              ? ` · S/N ${feedback.equipment.serial_number}`
              : ''}
            {feedback.equipment?.category_name
              ? ` · ${feedback.equipment.category_name}`
              : ''}
          </div>
          {!isError && !isPreview && (
            <p className="mt-1.5 text-xs leading-snug text-foreground/80">
              Даты отгрузки: <b>{projectPeriod}</b>.
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!canShowInCart && !isError && feedback.equipment && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 text-[0.71875rem]"
              onClick={onAdd}
              data-testid="scan-result-add"
            >
              Добавить
            </Button>
          )}
          {canShowInCart && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 text-[0.71875rem]"
              onClick={onShowInCart}
            >
              Показать в корзине
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-6 w-6 p-0"
            aria-label="Скрыть сообщение"
            onClick={onClose}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {description && (
        <div className="bg-muted/40 px-3.5 py-3">
          <p
            data-testid="scan-result-description"
            className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-card px-3 py-2.5 text-xs leading-normal text-foreground/80"
          >
            {description}
          </p>
        </div>
      )}
    </div>
  );
}

export function ShipmentEquipmentEditor(props: ShipmentEquipmentEditorProps) {
  const { mode, project } = props;
  const addShipment = props.mode === 'add' ? props.shipment : null;
  const isCreate = mode === 'create';

  const queryClient = useQueryClient();
  const [entries, setEntries] = useState<CartEntry[]>([]);
  const [barcode, setBarcode] = useState('');
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [lastScan, setLastScan] = useState<ScanFeedback | null>(null);
  const [lastResult, setLastResult] = useState<LastResult | null>(null);
  const [failedReasons, setFailedReasons] = useState<Record<number, string>>({});
  const [dockOpen, setDockOpen] = useState(false);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);

  // Header state. In create the prefilled values are frozen for the lifetime
  // of the editor; in add the saved values mirror the last server-confirmed
  // shipment fields so "changed" checks and rollbacks compare against them.
  const [prefilledName] = useState(() => defaultShipmentName(project));
  const initialPeriod: ShipmentPeriod = isCreate
    ? project.start_date && project.end_date
      ? { start: project.start_date, end: project.end_date }
      : { start: null, end: null }
    : addShipment
      ? { start: addShipment.start_date, end: addShipment.end_date }
      : { start: null, end: null };
  const [savedName, setSavedName] = useState(() =>
    isCreate ? prefilledName : (addShipment?.name ?? '')
  );
  const [name, setName] = useState(() =>
    isCreate ? prefilledName : (addShipment?.name ?? '')
  );
  const [savedNotes, setSavedNotes] = useState(() =>
    isCreate ? '' : (addShipment?.notes ?? '')
  );
  const [notes, setNotes] = useState(() =>
    isCreate ? '' : (addShipment?.notes ?? '')
  );
  const [savedPeriod, setSavedPeriod] = useState<ShipmentPeriod>(initialPeriod);
  const [period, setPeriod] = useState<ShipmentPeriod>(initialPeriod);
  const [savedContactId, setSavedContactId] = useState<number | null>(() =>
    isCreate ? project.client_id : (addShipment?.contact_client_id ?? null)
  );
  const [savedContactName, setSavedContactName] = useState<string | undefined>(() =>
    isCreate ? undefined : addShipment?.contact_client_name
  );
  const [savedStatus, setSavedStatus] = useState<ShipmentStatus>(() =>
    isCreate ? ShipmentStatus.BOOKED : (addShipment?.status ?? ShipmentStatus.BOOKED)
  );
  const [savedBookings, setSavedBookings] = useState<ShipmentBooking[]>(() =>
    isCreate ? [] : (addShipment?.bookings ?? [])
  );
  const [contactSelection, setContactSelection] = useState<number | null>(() =>
    isCreate ? null : (addShipment?.contact_client_id ?? null)
  );
  const [clientOpen, setClientOpen] = useState(false);
  const [periodConflicts, setPeriodConflicts] = useState<ShipmentDateConflict[]>([]);
  const [periodPickerKey, setPeriodPickerKey] = useState(0);
  const [savingFields, setSavingFields] = useState<Set<HeaderField>>(() => new Set());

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
    }
  });

  const prefilledContactId = isCreate
    ? activeClients
      ? activeClients.some((client) => client.id === project.client_id)
        ? project.client_id
        : null
      : project.client_id
    : null;
  const contactId = isCreate
    ? (contactSelection ?? prefilledContactId)
    : (contactSelection ?? savedContactId);
  const selectedClientName =
    activeClients?.find((client) => client.id === contactId)?.name ??
    (contactId !== null && contactId === savedContactId && savedContactName
      ? savedContactName
      : undefined) ??
    (isCreate && activeClients === undefined && contactId === project.client_id
      ? project.client_name
      : undefined);

  const datesEditable = isCreate || isShipmentMutableStatus(savedStatus);
  const addStatusAllowed = isShipmentMutableStatus(savedStatus);
  const isFieldSaving = (field: HeaderField) => savingFields.has(field);
  const headerSaving = savingFields.size > 0;
  const canAddPositions = isCreate || addStatusAllowed;

  // Mirrors `entries` so a burst of scans composes correctly before React
  // re-renders, without computing the next cart inside a state updater —
  // StrictMode invokes updaters twice, which would double every toast.
  const entriesRef = useRef<CartEntry[]>([]);
  const submitLock = useRef(false);
  const cartRef = useRef<HTMLDivElement>(null);
  const patchChainRef = useRef<Promise<void>>(Promise.resolve());

  const commit = (next: CartEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
  };

  const markFieldSaving = (field: HeaderField, pending: boolean) => {
    setSavingFields((current) => {
      const next = new Set(current);
      if (pending) next.add(field);
      else next.delete(field);
      return next;
    });
  };

  /** Header PATCHes are serialized through one queue (AD-19). */
  const runSerializedPatch = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = patchChainRef.current.then(task);
    patchChainRef.current = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // The parent query may refetch positions after a batch or an external
  // update; keep the server mirror in sync. A header draft changes to the new
  // server value only when it still matches the previous confirmed value.
  const lastSyncedShipmentRef = useRef<ShipmentWithBookings | null>(null);
  useEffect(() => {
    if (!addShipment || addShipment === lastSyncedShipmentRef.current) return;
    lastSyncedShipmentRef.current = addShipment;
    const nextName = addShipment.name ?? '';
    const nextNotes = addShipment.notes ?? '';
    const nextPeriod = { start: addShipment.start_date, end: addShipment.end_date };
    const nextContactId = addShipment.contact_client_id ?? null;

    setSavedStatus(addShipment.status);
    setSavedBookings(addShipment.bookings ?? []);
    setSavedName(nextName);
    setSavedNotes(nextNotes);
    setSavedPeriod(nextPeriod);
    setSavedContactId(nextContactId);
    setSavedContactName(addShipment.contact_client_name);

    if (name === savedName) setName(nextName);
    if (notes === savedNotes) setNotes(nextNotes);
    if (samePeriod(period.start, period.end, savedPeriod.start, savedPeriod.end)) {
      setPeriod(nextPeriod);
    }
    if (contactSelection === savedContactId) setContactSelection(nextContactId);
  }, [
    addShipment,
    contactSelection,
    name,
    notes,
    period,
    savedContactId,
    savedName,
    savedNotes,
    savedPeriod
  ]);

  useEffect(() => {
    if (highlightedId === null) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 2500);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  // «Показать в корзине» moves focus to the actual row, not just the scroll
  // position: the dock may have just been expanded, so this runs after render.
  // The right-column cart stays in the DOM below 1280 px while hidden, so prefer
  // the visible copy of the row.
  useEffect(() => {
    if (highlightedId === null) return;
    const targets = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-cart-focus="${highlightedId}"]`)
    );
    const target = targets.find((element) => element.offsetParent !== null) ?? targets[0];
    target?.focus({ preventScroll: true });
  }, [highlightedId, dockOpen, entries]);

  // In add mode only the server-confirmed period drives cart defaults and the
  // next batch; a pending/unsaved draft never leaks into them (AD-18).
  const shipmentStart = isCreate ? period.start : savedPeriod.start;
  const shipmentEnd = isCreate ? period.end : savedPeriod.end;
  const projectPeriod = formatPeriod(shipmentStart, shipmentEnd);
  const inCartIds = new Set(entries.map((entry) => entry.equipment_id));

  const clearFailure = (equipmentId: number) => {
    setFailedReasons((current) => {
      if (!(equipmentId in current)) return current;
      const next = { ...current };
      delete next[equipmentId];
      return next;
    });
  };

  const push = (equipment: Equipment) => {
    const { entries: next, outcome } = addToCart(entriesRef.current, equipment);
    commit(next);
    reportOutcome(outcome, equipment.name);
    return { outcome, entries: next };
  };

  const handleAddEquipment = (equipment: Equipment) => {
    if (!canAddPositions) {
      toast.warning('Отгрузка недоступна для добавления позиций');
      return;
    }
    push(equipment);
  };

  /** A catalogue click previews the position; the «+» button owns the cart. */
  const handlePreviewEquipment = (equipment: Equipment) => {
    setLastScan({
      kind: 'preview',
      code: equipment.barcode,
      title: equipment.name,
      equipment
    });
  };

  // Scanning adds straight to the cart — the same immediate feedback the legacy
  // project page gave, without a round trip through the search results.
  const lookupAndAdd = async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed || isLookingUp || submitLock.current) return;
    if (!canAddPositions) {
      toast.warning('Отгрузка недоступна для добавления позиций');
      setBarcode('');
      return;
    }

    setIsLookingUp(true);
    try {
      const equipment = await equipmentService.getByBarcode(trimmed);
      // The lookup may outlive the start of the submit: the batch was already
      // sent without this position, so adding it now would book it silently
      // after the fact. `submitLock` is set synchronously by `handleSubmit`
      // before `isSubmitting` re-renders, so it covers the whole submission.
      if (submitLock.current) {
        setBarcode('');
        return;
      }
      const { outcome, entries: next } = push(equipment);
      setLastScan(feedbackForOutcome(outcome, equipment, next));
      setBarcode('');
    } catch {
      toast.error(`Оборудование со штрихкодом ${trimmed} не найдено`);
      setLastScan({
        kind: 'error',
        code: trimmed,
        title: `Оборудование со штрихкодом ${trimmed} не найдено`
      });
    } finally {
      setIsLookingUp(false);
    }
  };

  // Capture is global and ignores where the caret is, so a scan reaches the cart
  // whether focus sits in the barcode field, in the catalogue search box, or
  // nowhere at all. The field below stays for typing a code by hand.
  useGlobalScanCapture({
    enabled: !isSubmitting,
    shouldIgnore: shouldIgnoreHeaderScan,
    onScan: (scanned) => {
      setBarcode('');
      void lookupAndAdd(scanned);
    },
    onInvalid: (scanned) => {
      setBarcode('');
      toast.error(`Не удалось распознать штрихкод: ${scanned}`);
    }
  });

  const refreshCaches = async (shipmentId: number, equipmentIds: Iterable<number>) => {
    const invalidations = [
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.bookings(project.id, shipmentId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.detail(project.id, shipmentId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipments.list(project.id),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.project.detail(project.id),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
    ];
    for (const equipmentId of new Set(equipmentIds)) {
      invalidations.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.equipment.history(equipmentId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.equipment.detail(equipmentId),
        }),
      );
    }
    await Promise.all(invalidations);
  };

  /**
   * Header PATCH invalidation (AD-16/AD-19): shipment families plus the
   * history of every position of the shipment, including completed rows.
   */
  const invalidateHeaderCaches = async (
    shipmentId: number,
    equipmentIds: Iterable<number>
  ) => {
    const invalidations = [
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.bookings(project.id, shipmentId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.detail(project.id, shipmentId),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipments.list(project.id),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.project.detail(project.id),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.bookings.all() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clients.projects() }),
    ];
    for (const equipmentId of new Set(equipmentIds)) {
      invalidations.push(
        queryClient.invalidateQueries({
          queryKey: queryKeys.equipment.history(equipmentId),
        })
      );
    }
    await Promise.all(invalidations);
  };

  const patchShipment = (
    shipmentId: number,
    payload: ShipmentUpdate
  ): Promise<ShipmentWithBookings> =>
    runSerializedPatch(() => shipmentsService.update(project.id, shipmentId, payload));

  const shipmentEquipmentIds = (updated?: ShipmentWithBookings): Set<number> =>
    new Set<number>([
      ...savedBookings.map((booking) => booking.equipment_id),
      ...(updated?.bookings ?? []).map((booking) => booking.equipment_id),
    ]);

  const applyServerFields = (updated?: ShipmentWithBookings) => {
    if (!updated) return;
    if (updated.status) setSavedStatus(updated.status);
    if (Array.isArray(updated.bookings)) setSavedBookings(updated.bookings);
  };

  const saveName = async (nextName: string) => {
    if (!addShipment) return;
    markFieldSaving('name', true);
    try {
      const updated = await patchShipment(addShipment.id, { name: nextName });
      const serverName = updated?.name ?? nextName;
      setSavedName(serverName);
      setName(serverName);
      applyServerFields(updated);
      await invalidateHeaderCaches(addShipment.id, shipmentEquipmentIds(updated));
    } catch (error) {
      setName(savedName);
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Ошибка сохранения отгрузки'
      );
      console.error(error);
    } finally {
      markFieldSaving('name', false);
    }
  };

  const saveNotes = async (nextNotes: string) => {
    if (!addShipment) return;
    markFieldSaving('notes', true);
    try {
      const updated = await patchShipment(addShipment.id, { notes: nextNotes });
      const serverNotes = updated?.notes ?? nextNotes;
      setSavedNotes(serverNotes);
      setNotes(serverNotes);
      applyServerFields(updated);
      await invalidateHeaderCaches(addShipment.id, shipmentEquipmentIds(updated));
    } catch (error) {
      setNotes(savedNotes);
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Ошибка сохранения отгрузки'
      );
      console.error(error);
    } finally {
      markFieldSaving('notes', false);
    }
  };

  const saveContact = async (nextId: number, nextName: string) => {
    if (!addShipment) return;
    markFieldSaving('contact', true);
    try {
      const updated = await patchShipment(addShipment.id, {
        contact_client_id: nextId,
      });
      const serverId = updated?.contact_client_id ?? nextId;
      const serverName = updated?.contact_client_name ?? nextName;
      setSavedContactId(serverId);
      setSavedContactName(serverName);
      setContactSelection(serverId);
      applyServerFields(updated);
      await invalidateHeaderCaches(addShipment.id, shipmentEquipmentIds(updated));
    } catch (error) {
      setContactSelection(savedContactId);
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Ошибка сохранения отгрузки'
      );
      console.error(error);
    } finally {
      markFieldSaving('contact', false);
    }
  };

  const savePeriod = async (nextStart: string, nextEnd: string) => {
    if (!addShipment) return;
    markFieldSaving('period', true);
    try {
      const updated = await patchShipment(addShipment.id, {
        start_date: nextStart,
        end_date: nextEnd,
      });
      const serverStart = updated?.start_date ?? nextStart;
      const serverEnd = updated?.end_date ?? nextEnd;
      setSavedPeriod({ start: serverStart, end: serverEnd });
      setPeriod({ start: serverStart, end: serverEnd });
      applyServerFields(updated);
      const conflicts = updated?.date_conflicts ?? [];
      setPeriodConflicts(conflicts);
      await invalidateHeaderCaches(addShipment.id, shipmentEquipmentIds(updated));
      if (conflicts.length > 0) {
        toast.warning('Период обновлён, но часть позиций сохранена с прежними датами');
      }
    } catch (error) {
      setPeriod(savedPeriod);
      setPeriodPickerKey((key) => key + 1);
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Ошибка сохранения отгрузки'
      );
      console.error(error);
    } finally {
      markFieldSaving('period', false);
    }
  };

  const handleNameBlur = () => {
    if (isCreate || isFieldSaving('name')) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error('Введите название отгрузки');
      setName(savedName);
      return;
    }
    if (trimmed === savedName) {
      setName(savedName);
      return;
    }
    setName(trimmed);
    void saveName(trimmed);
  };

  const handleNotesBlur = () => {
    if (isCreate || isFieldSaving('notes') || notes === savedNotes) return;
    void saveNotes(notes);
  };

  const handleSelectClient = (client: { id: number; name: string }) => {
    if (!isCreate && isFieldSaving('contact')) return;
    setClientOpen(false);
    if (isCreate) {
      setContactSelection(client.id);
      return;
    }
    if (client.id === savedContactId) {
      setContactSelection(client.id);
      return;
    }
    setContactSelection(client.id);
    void saveContact(client.id, client.name);
  };

  const periodValid = isValidPeriodRange(period.start, period.end);
  const contactValid =
    contactId !== null && activeClients?.some((client) => client.id === contactId);
  const canCreate =
    isCreate &&
    entries.length > 0 &&
    name.trim().length > 0 &&
    contactValid &&
    periodValid &&
    entries.every((entry) => isEntryValid(entry, period.start, period.end));

  const handleCreateSubmit = async () => {
    if (props.mode !== 'create' || !canCreate || isSubmitting || submitLock.current) return;
    if (contactId === null || !period.start || !period.end) return;

    const submitted = entries;
    const bookings: ShipmentCreate['bookings'] = [];
    for (const entry of submitted) {
      const dates = resolveEntryPeriod(entry, period.start, period.end);
      if (!dates || !dates.start || !dates.end) return;
      bookings.push({
        equipment_id: entry.equipment_id,
        start_date: dates.start,
        end_date: dates.end,
        quantity: entry.quantity,
      });
    }

    const payload: ShipmentCreate = {
      ...(name.trim() !== prefilledName ? { name: name.trim() } : {}),
      ...(contactId !== prefilledContactId ? { contact_client_id: contactId } : {}),
      start_date: period.start,
      end_date: period.end,
      notes,
      bookings,
    };

    submitLock.current = true;
    setIsSubmitting(true);
    try {
      const shipment = await shipmentsService.create(project.id, payload);
      const equipmentIds = new Set<number>([
        ...submitted.map((entry) => entry.equipment_id),
        ...(shipment.bookings ?? []).map((booking) => booking.equipment_id),
      ]);
      await refreshCaches(shipment.id, equipmentIds);
      toast.success('Отгрузка создана');
      commit([]);
      setFailedReasons({});
      setLastResult(null);
      props.onDone(shipment);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Ошибка при создании отгрузки');
      console.error(error);
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (isCreate) {
      await handleCreateSubmit();
      return;
    }
    if (
      props.mode !== 'add' ||
      !addShipment ||
      !entries.length ||
      isLookingUp ||
      submitLock.current ||
      !addStatusAllowed ||
      headerSaving ||
      !shipmentStart ||
      !shipmentEnd
    ) {
      return;
    }
    submitLock.current = true;

    const shipment = addShipment;
    const submitted = entries;
    const equipmentIds = new Set<number>([
      ...submitted.map((entry) => entry.equipment_id),
      ...savedBookings.map((booking) => booking.equipment_id),
    ]);
    setIsSubmitting(true);
    try {
      const result = await addEquipmentBatchToProject({
        entries: submitted,
        projectId: project.id,
        shipmentId: shipment.id,
        clientId: project.client_id,
        projectStart: shipmentStart,
        projectEnd: shipmentEnd,
        existingBookings: savedBookings,
        deps: {
          checkAvailability: (id, start, end) =>
            equipmentService.checkAvailability(id, start, end),
          createBooking: (data) => bookingsService.create(data),
          updateBooking: (id, data) => bookingsService.update(id, data)
        }
      });

      // One refresh after the whole batch, as the legacy flow did.
      await refreshCaches(shipment.id, equipmentIds);

      if (result.errorCount === 0) {
        toast.success(`Добавлено позиций: ${result.successCount}`);
        commit([]);
        setFailedReasons({});
        setLastResult(null);
        props.onDone();
        return;
      }

      // Partial success: successful positions leave the cart, so pressing the
      // button again cannot book them twice (non-serialized ones would bump
      // their quantity on a merge). Failures stay with their reason attached.
      const reasons: Record<number, string> = {};
      for (const error of result.errors) reasons[error.equipment_id] = error.message;
      const failedIds = new Set(result.errors.map((error) => error.equipment_id));
      const failedEntries = submitted.filter((entry) => failedIds.has(entry.equipment_id));
      const addedEntries = submitted.filter((entry) => !failedIds.has(entry.equipment_id));

      commit(failedEntries);
      setFailedReasons(reasons);
      setLastResult({
        total: submitted.length,
        successCount: result.successCount,
        addedNames: addedEntries.map((entry) => entry.name)
      });
    } catch (error) {
      // Per-position failures are collected inside the batch, so reaching here
      // means the batch itself broke — surface it instead of leaving the page
      // silently stuck.
      await refreshCaches(shipment.id, equipmentIds);
      toast.error('Ошибка при добавлении оборудования в отгрузку');
      console.error(error);
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const handleQuantity = (equipmentId: number, quantity: number) => {
    commit(setCartQuantity(entriesRef.current, equipmentId, quantity));
    clearFailure(equipmentId);
  };

  const handleRemove = (equipmentId: number) => {
    commit(removeFromCart(entriesRef.current, equipmentId));
    clearFailure(equipmentId);
  };

  const handleToggleProjectDates = (equipmentId: number, useProjectDates: boolean) => {
    commit(
      setCartDates(entriesRef.current, equipmentId, {
        useProjectDates,
        start: shipmentStart,
        end: shipmentEnd
      })
    );
    clearFailure(equipmentId);
  };

  const handleSetRange = (equipmentId: number, range: DateRange | undefined) => {
    commit(
      setCartDates(entriesRef.current, equipmentId, {
        useProjectDates: false,
        start: range?.from ? range.from.toISOString() : null,
        end: range?.to ? range.to.toISOString() : null
      })
    );
    clearFailure(equipmentId);
  };

  const handleUseCustomDates = (equipmentId: number) => {
    commit(
      setCartDates(entriesRef.current, equipmentId, {
        useProjectDates: false,
        start: shipmentStart,
        end: shipmentEnd
      })
    );
    clearFailure(equipmentId);
  };

  const handlePeriodChange = (range: DateRange | undefined) => {
    if (isCreate) {
      const from = range?.from ?? null;
      const to = range?.to ?? null;
      // A half-selected range is not a period: keep the previous pair.
      if ((from === null) !== (to === null)) return;
      setPeriod({
        start: from ? from.toISOString() : null,
        end: to ? to.toISOString() : null
      });
      return;
    }
    if (!datesEditable || isFieldSaving('period')) return;
    const start = range?.from ? range.from.toISOString() : null;
    const end = range?.to ? range.to.toISOString() : null;
    if (!start || !end) {
      // Only a complete pair is saved; restore the confirmed period on screen.
      setPeriod(savedPeriod);
      setPeriodPickerKey((key) => key + 1);
      return;
    }
    if (!isValidPeriodRange(start, end)) {
      setPeriod(savedPeriod);
      setPeriodPickerKey((key) => key + 1);
      toast.error('Укажите корректный период отгрузки: от 1 часа до 365 дней');
      return;
    }
    if (samePeriod(start, end, savedPeriod.start, savedPeriod.end)) {
      setPeriod({ start: savedPeriod.start, end: savedPeriod.end });
      setPeriodPickerKey((key) => key + 1);
      return;
    }
    setPeriod({ start, end });
    void savePeriod(start, end);
  };

  const handleClear = () => {
    if (!confirm('Очистить корзину?')) return;
    commit([]);
    setFailedReasons({});
    setLastResult(null);
  };

  const showInCart = () => {
    setDockOpen(true);
    const equipmentId = lastScan?.equipment?.id;
    if (equipmentId !== undefined) setHighlightedId(equipmentId);
    window.requestAnimationFrame(() => {
      cartRef.current?.scrollIntoView({ block: 'nearest' });
    });
  };

  const totalUnits = cartTotalUnits(entries);
  const breakdown = cartBreakdown(entries, shipmentStart, shipmentEnd);
  const hasFailures = Object.keys(failedReasons).length > 0;
  const submitHint = isCreate
    ? periodValid
      ? `${
          breakdown.customDatePositions === 0
            ? `После создания ${breakdown.positions === 1 ? 'позиция появится' : 'позиции появятся'} в отгрузке на периоде ${projectPeriod}.`
            : `Позиции по датам отгрузки получат период ${projectPeriod}; позиции со своими датами — свой период.`
        } Недоступность оборудования и конфликты проверит сервер при создании.`
      : 'Укажите период отгрузки.'
    : `${
        breakdown.customDatePositions === 0
          ? `После добавления ${breakdown.positions === 1 ? 'позиция появится' : 'позиции появятся'} в отгрузке на периоде ${projectPeriod}.`
          : `Позиции по датам отгрузки получат период ${projectPeriod}; позиции со своими датами — свой период.`
      } Доступность серийных проверим при добавлении: недоступные останутся в корзине с причиной.`;
  const addSubmitLabel = hasFailures && entries.length
    ? `Повторить для ${entries.length} ${positionsGenitive(entries.length)}`
    : entries.length
      ? `Добавить в отгрузку · ${entries.length}`
      : 'Добавить в отгрузку';

  const cartBody = (
    <>
      {lastResult && lastResult.addedNames.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-lg border border-success-border bg-success-subtle px-2.5 py-1.5 text-[0.65625rem] leading-snug text-success-subtle-foreground">
          <Check aria-hidden="true" className="mt-px h-3 w-3 shrink-0" />
          <span>
            <b className="font-semibold">Добавлено:</b> {lastResult.addedNames.join(' · ')}
          </span>
        </div>
      )}

      <Table className="table-fixed text-xs" aria-label="Позиции корзины">
        <colgroup>
          <col />
          <col style={{ width: 86 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 32 }} />
        </colgroup>
        <TableHeader className="bg-muted/60">
          <TableRow className="h-7 hover:bg-muted/60">
            <TableHead scope="col" className="h-7 py-0">Позиция</TableHead>
            <TableHead scope="col" className="h-7 py-0">Кол-во</TableHead>
            <TableHead scope="col" className="h-7 py-0">Даты</TableHead>
            <TableHead scope="col" className="h-7 w-8 py-0">
              <span className="sr-only">Действие</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <CartItemRow
              key={entry.equipment_id}
              entry={entry}
              projectPeriod={projectPeriod}
              error={failedReasons[entry.equipment_id]}
              highlighted={highlightedId === entry.equipment_id}
              disabled={isSubmitting}
              onQuantity={handleQuantity}
              onRemove={handleRemove}
              onToggleProjectDates={handleToggleProjectDates}
              onSetRange={handleSetRange}
              onUseCustomDates={handleUseCustomDates}
            />
          ))}
        </TableBody>
      </Table>
    </>
  );

  const createSubmitDisabled = !canCreate || isSubmitting || isLookingUp;
  const addSubmitDisabled =
    !entries.length ||
    isSubmitting ||
    isLookingUp ||
    !addStatusAllowed ||
    headerSaving ||
    !shipmentStart ||
    !shipmentEnd;
  const statusLabel = getShipmentStatusPresentation(
    isCreate ? previewCreateStatus(period) : savedStatus
  ).label;

  return (
    <fieldset disabled={isSubmitting} aria-busy={isSubmitting} className="flex min-h-0 min-w-0 flex-col gap-3 xl:h-full">
      {/* The bar itself is disabled during the submit, so a visually hidden
          status is the only thing a screen reader gets from the frozen form. */}
      <span role="status" className="sr-only">
        {isSubmitting
          ? isCreate
            ? 'Создание отгрузки…'
            : 'Добавление оборудования в отгрузку…'
          : ''}
      </span>

      <header
        className="shrink-0 rounded-[10px] border bg-card p-3.5"
        data-testid="shipment-editor-header"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-tight">
              {isCreate ? 'Новая отгрузка' : 'Добавить оборудование'}
            </h1>
            <div
              className="mt-1 text-sm text-muted-foreground"
              data-testid="shipment-header-project"
            >
              Проект:{' '}
              <span className="font-semibold text-foreground">{project.name}</span>
            </div>
          </div>
          <div
            className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
            data-testid="shipment-header-meta"
          >
            <span className="inline-flex items-center gap-1">
              Статус:
              <Badge variant="secondary" data-testid="shipment-status">
                {statusLabel}
              </Badge>
            </span>
            <span className="inline-flex items-center gap-1">
              Позиций:
              <span
                className="font-semibold text-foreground"
                data-testid="shipment-positions-count"
              >
                {isCreate ? entries.length : savedBookings.length}
              </span>
            </span>
          </div>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="shipment-name">Название отгрузки</Label>
              {isFieldSaving('name') && <SavingIndicator testId="shipment-name-saving" />}
            </div>
            <Input
              id="shipment-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={isCreate ? undefined : handleNameBlur}
              disabled={isFieldSaving('name')}
              placeholder="Например: Камера 1"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="shipment-contact">Клиент</Label>
              {isFieldSaving('contact') && <SavingIndicator testId="shipment-contact-saving" />}
            </div>
            <Popover open={clientOpen} onOpenChange={setClientOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="shipment-contact"
                  type="button"
                  variant="outline"
                  role="combobox"
                  aria-expanded={clientOpen}
                  disabled={isFieldSaving('contact')}
                  className="w-full justify-between font-normal"
                >
                  {selectedClientName ?? 'Поиск клиента...'}
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                <Command>
                  <CommandInput placeholder="Введите имя клиента..." />
                  <CommandList>
                    <CommandEmpty>Клиент не найден</CommandEmpty>
                    <CommandGroup>
                      {activeClients?.map((client) => (
                        <CommandItem
                          key={client.id}
                          value={`${client.id}-${client.name}`}
                          onSelect={() => handleSelectClient(client)}
                        >
                          <Check
                            className={cn(
                              'mr-2 h-4 w-4',
                              contactId === client.id ? 'opacity-100' : 'opacity-0',
                            )}
                          />
                          {client.name}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            {clientsLoadFailed && (
              <div
                className="flex items-center justify-between gap-2 text-[0.6875rem] text-destructive"
                data-testid="shipment-clients-error"
              >
                <span>Не удалось загрузить клиентов</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto px-1 py-0 text-[0.6875rem]"
                  disabled={clientsFetching}
                  onClick={() => void refetchClients()}
                >
                  Повторить
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="shipment-period">Даты отгрузки</Label>
              {isFieldSaving('period') && <SavingIndicator testId="shipment-period-saving" />}
            </div>
            <DateTimeRangePicker
              key={`shipment-period-${periodPickerKey}`}
              id="shipment-period"
              disabled={!isCreate && (!datesEditable || isFieldSaving('period'))}
              date={{
                from: period.start ? parseISO(period.start) : undefined,
                to: period.end ? parseISO(period.end) : undefined
              }}
              setDate={handlePeriodChange}
            />
            {!isCreate && !datesEditable && (
              <p
                className="text-[0.6875rem] leading-snug text-muted-foreground"
                data-testid="shipment-period-locked"
              >
                Даты нельзя изменить для отгрузки в этом статусе.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="shipment-notes">Заметки</Label>
              {isFieldSaving('notes') && <SavingIndicator testId="shipment-notes-saving" />}
            </div>
            <Textarea
              id="shipment-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              onBlur={isCreate ? undefined : handleNotesBlur}
              disabled={isFieldSaving('notes')}
            />
          </div>
        </div>

        {!isCreate && periodConflicts.length > 0 && (
          <div
            data-testid="shipment-date-conflicts"
            role="status"
            className="mt-3 flex items-start gap-2 rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-[0.6875rem] leading-snug text-warning-subtle-foreground"
          >
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div className="font-semibold">
                Период обновлён, но часть позиций сохранена с прежними датами.
              </div>
              <ul className="space-y-0.5">
                {periodConflicts.map((conflict) => {
                  const booking =
                    savedBookings.find((item) => item.id === conflict.booking_id) ??
                    savedBookings.find(
                      (item) => item.equipment_id === conflict.equipment_id
                    );
                  const name = booking?.equipment_name ?? `Позиция №${conflict.booking_id}`;
                  return (
                    <li key={conflict.booking_id}>
                      {name}: {conflictReasonLabel(conflict.reason)}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}
      </header>

      {/* The same scan bar as the acceptance page: one shared component. */}
      <ProjectScanBar
        value={barcode}
        onChange={(event) => setBarcode(event.target.value)}
        onClear={() => setBarcode('')}
        onSubmit={() => void lookupAndAdd(barcode)}
        placeholder="Скан или код — в корзину"
        ariaLabel="Штрихкод оборудования: Enter добавляет позицию в корзину"
        hint="Скан и ручной ввод штрихкода добавляют позицию в корзину. Каталог ищет по названию, S/N и штрихкоду."
        hintId="equipment-scan-hint"
        autoFocus
        testId="scan-input"
      />

      <div
        data-testid="add-equipment-columns"
        className="grid min-h-0 gap-4 xl:flex-1 xl:grid-cols-[minmax(0,56fr)_minmax(0,44fr)] xl:gap-6"
      >
        {/* Catalogue column: the scan result and the partial-result banner keep
            its width, so the cart stays a full-height column on the right. */}
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {lastScan && (
            <ScanResultStrip
              feedback={lastScan}
              projectPeriod={projectPeriod}
              canShowInCart={Boolean(
                lastScan.equipment && entries.some((entry) => entry.equipment_id === lastScan.equipment?.id)
              )}
              onAdd={() => {
                if (lastScan.equipment) handleAddEquipment(lastScan.equipment);
              }}
              onShowInCart={showInCart}
              onClose={() => setLastScan(null)}
            />
          )}

          {lastResult && (
            <div
              data-testid="add-equipment-result-banner"
              role="status"
              aria-live="polite"
              className="flex shrink-0 items-center gap-3 rounded-[10px] border border-warning-border bg-warning-subtle px-3.5 py-2.5"
            >
              <div className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning-subtle-foreground">
                <AlertTriangle aria-hidden="true" className="h-4 w-4" />
              </div>
              <p className="flex-1 text-xs leading-snug text-warning-subtle-foreground">
                <b className="font-semibold">
                  {lastResult.successCount > 0
                    ? `Добавлено ${lastResult.successCount} из ${lastResult.total} ${positionsGenitive(lastResult.total)}.`
                    : 'Не добавлено ни одной позиции.'}
                </b>{' '}
                {entries.length === 1
                  ? 'Осталась 1 позиция'
                  : `Осталось ${entries.length} ${positionsWord(entries.length)}`}{' '}
                — причины указаны в корзине.
              </p>
            </div>
          )}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border bg-card">
            <div className="min-h-0 flex-1 p-2">
              <EquipmentPicker
                onAdd={handleAddEquipment}
                inCartIds={inCartIds}
                onPreview={handlePreviewEquipment}
              />
            </div>
          </div>
        </div>

        {/* Cart — the right column from 1280 px. */}
        <aside
          ref={cartRef}
          data-testid="add-equipment-cart"
          className="hidden min-h-0 flex-col overflow-hidden rounded-[10px] border bg-card xl:flex"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              Корзина
              <Badge variant="secondary" className="text-[0.625rem]">
                {entries.length}
              </Badge>
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 text-[0.625rem]"
              disabled={!entries.length || isSubmitting || isLookingUp}
              onClick={handleClear}
            >
              Очистить
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
            {entries.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-6 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
                  <PackageOpen aria-hidden="true" className="h-5 w-5" />
                </div>
                <div className="text-[0.8125rem] font-semibold">Корзина пуста</div>
              </div>
            ) : (
              cartBody
            )}
          </div>

          {!isCreate && (
            <div className="shrink-0 space-y-1.5 border-t px-3 py-2.5">
              <div className="flex items-center gap-1.5">
                <Button
                  className="flex-1"
                  data-testid="add-to-project"
                  disabled={addSubmitDisabled}
                  onClick={() => void handleSubmit()}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Добавление...
                    </>
                  ) : (
                    addSubmitLabel
                  )}
                </Button>
                {entries.length > 0 && (
                  <Hint label="Что произойдёт при добавлении">{submitHint}</Hint>
                )}
              </div>
              {hasFailures && (
                <div className="text-center text-[0.625rem] leading-snug text-muted-foreground">
                  Или измените даты у позиции и отправьте снова
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* 1024–1279 px: the cart becomes a bottom dock so the catalogue keeps
          the full width. */}
      <div data-testid="cart-dock" className="shrink-0 rounded-[10px] border bg-card xl:hidden">
        <div className="flex h-[54px] items-center gap-2 px-3.5">
          <div className="flex shrink-0 items-center gap-1.5 text-xs font-semibold">
            Корзина
            <Badge variant="secondary" className="text-[0.625rem]">
              {entries.length}
            </Badge>
          </div>
          <div className="min-w-0 truncate text-[0.6875rem] text-muted-foreground">
            {breakdown.positions} поз. · {totalUnits} шт. · {projectPeriod}
          </div>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0"
            aria-expanded={dockOpen}
            aria-controls="cart-dock-body"
            onClick={() => setDockOpen((current) => !current)}
            data-testid="cart-dock-toggle"
          >
            {dockOpen ? (
              <>
                <ChevronDown className="mr-1 h-3 w-3" /> Свернуть
              </>
            ) : (
              <>
                <ChevronUp className="mr-1 h-3 w-3" /> Развернуть
              </>
            )}
          </Button>
          {!isCreate && (
            <Button
              size="sm"
              className="h-8 shrink-0"
              disabled={addSubmitDisabled}
              onClick={() => void handleSubmit()}
            >
              {isSubmitting ? (
                <><Loader2 className="h-3 w-3 animate-spin" /> Добавление...</>
              ) : (
                `Добавить в отгрузку${entries.length ? ` · ${entries.length}` : ''}`
              )}
            </Button>
          )}
        </div>

        {dockOpen && (
          <div id="cart-dock-body" className="max-h-[40vh] space-y-1.5 overflow-auto px-3.5 pb-2.5">
            {entries.length === 0 ? (
              <p className="py-3 text-center text-[0.6875rem] text-muted-foreground">
                Корзина пуста
              </p>
            ) : (
              cartBody
            )}
          </div>
        )}
      </div>

      {isCreate && (
        <div
          className="flex shrink-0 flex-wrap items-center justify-end gap-2 rounded-[10px] border bg-card px-3 py-2.5"
          data-testid="create-shipment-footer"
        >
          {entries.length > 0 && <Hint label="Что произойдёт при создании">{submitHint}</Hint>}
          <Button
            type="button"
            data-testid="create-shipment"
            disabled={createSubmitDisabled}
            onClick={() => void handleSubmit()}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Создание...
              </>
            ) : (
              'Создать отгрузку'
            )}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
