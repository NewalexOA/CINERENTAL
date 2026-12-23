import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DateRange } from 'react-day-picker';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { Hint } from '../../../components/ui/hint';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';
import { cn } from '../../../lib/utils';
import { queryKeys } from '@/lib/queryKeys';
import { Link } from 'react-router-dom';

import { Equipment } from '../../../types/equipment';
import { Project } from '../../../types/project';
import type { ShipmentWithBookings } from '../../../types/shipment';
import { equipmentService } from '../../../services/equipment';
import { bookingsService } from '../../../services/bookings';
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

interface AddEquipmentPanelProps {
  project: Project;
  /** The selected shipment with its positions that receives the equipment. */
  shipment: ShipmentWithBookings;
  /** Called after the whole cart has been added and the page should close. */
  onDone: () => void;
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

export function AddEquipmentPanel({ project, shipment, onDone }: AddEquipmentPanelProps) {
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

  // Mirrors `entries` so a burst of scans composes correctly before React
  // re-renders, without computing the next cart inside a state updater —
  // StrictMode invokes updaters twice, which would double every toast.
  const entriesRef = useRef<CartEntry[]>([]);
  const submitLock = useRef(false);
  const cartRef = useRef<HTMLDivElement>(null);

  const commit = (next: CartEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
  };

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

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

  const projectPeriod = formatPeriod(shipment.start_date, shipment.end_date);
  const shipmentBookings = shipment.bookings;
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
    onScan: (scanned) => {
      setBarcode('');
      void lookupAndAdd(scanned);
    },
    onInvalid: (scanned) => {
      setBarcode('');
      toast.error(`Не удалось распознать штрихкод: ${scanned}`);
    }
  });

  const refreshCaches = async (equipmentIds: Iterable<number>) => {
    const invalidations = [
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.bookings(project.id, shipment.id),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.shipment.detail(project.id, shipment.id),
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

  const handleSubmit = async () => {
    if (!entries.length || isLookingUp || submitLock.current) return;
    submitLock.current = true;

    const submitted = entries;
    const equipmentIds = new Set<number>([
      ...submitted.map((entry) => entry.equipment_id),
      ...shipmentBookings.map((booking) => booking.equipment_id),
    ]);
    setIsSubmitting(true);
    try {
      const result = await addEquipmentBatchToProject({
        entries: submitted,
        projectId: project.id,
        shipmentId: shipment.id,
        clientId: project.client_id,
        projectStart: shipment.start_date,
        projectEnd: shipment.end_date,
        existingBookings: shipmentBookings,
        deps: {
          checkAvailability: (id, start, end) =>
            equipmentService.checkAvailability(id, start, end),
          createBooking: (data) => bookingsService.create(data),
          updateBooking: (id, data) => bookingsService.update(id, data)
        }
      });

      // One refresh after the whole batch, as the legacy flow did.
      await refreshCaches(equipmentIds);

      if (result.errorCount === 0) {
        toast.success(`Добавлено позиций: ${result.successCount}`);
        commit([]);
        setFailedReasons({});
        setLastResult(null);
        onDone();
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
      await refreshCaches(equipmentIds);
      toast.error('Ошибка при добавлении оборудования в проект');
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
        start: shipment.start_date,
        end: shipment.end_date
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
        start: shipment.start_date,
        end: shipment.end_date
      })
    );
    clearFailure(equipmentId);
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
  const breakdown = cartBreakdown(entries, shipment.start_date, shipment.end_date);
  const hasFailures = Object.keys(failedReasons).length > 0;
  const submitHint = `${
    breakdown.customDatePositions === 0
      ? `После добавления ${breakdown.positions === 1 ? 'позиция появится' : 'позиции появятся'} в отгрузке на периоде ${projectPeriod}.`
      : `Позиции по датам отгрузки получат период ${projectPeriod}; позиции со своими датами — свой период.`
  } Доступность серийных проверим при добавлении: недоступные останутся в корзине с причиной.`;
  const submitLabel = hasFailures && entries.length
    ? `Повторить для ${entries.length} ${positionsGenitive(entries.length)}`
    : entries.length
      ? `Добавить в проект · ${entries.length}`
      : 'Добавить в проект';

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

  return (
    <fieldset disabled={isSubmitting} aria-busy={isSubmitting} className="flex min-h-0 min-w-0 flex-col gap-3 xl:h-full">
      {/* The bar itself is disabled during the submit, so a visually hidden
          status is the only thing a screen reader gets from the frozen form. */}
      <span role="status" className="sr-only">
        {isSubmitting ? 'Добавление оборудования в проект…' : ''}
      </span>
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
                if (lastScan.equipment) push(lastScan.equipment);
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
              <EquipmentPicker onAdd={push} inCartIds={inCartIds} onPreview={handlePreviewEquipment} />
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

          <div className="shrink-0 space-y-1.5 border-t px-3 py-2.5">
            <div className="flex items-center gap-1.5">
              <Button
                className="flex-1"
                data-testid="add-to-project"
                disabled={!entries.length || isSubmitting || isLookingUp}
                onClick={() => void handleSubmit()}
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Добавление...
                  </>
                ) : (
                  submitLabel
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
          <Button
            size="sm"
            className="h-8 shrink-0"
            disabled={!entries.length || isSubmitting || isLookingUp}
            onClick={() => void handleSubmit()}
          >
            {isSubmitting ? (
              <><Loader2 className="h-3 w-3 animate-spin" /> Добавление...</>
            ) : (
              `Добавить в проект${entries.length ? ` · ${entries.length}` : ''}`
            )}
          </Button>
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
    </fieldset>
  );
}
