import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DateRange } from 'react-day-picker';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Barcode,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Minus,
  PackageOpen,
  Plus,
  ScanLine,
  Trash2,
  X
} from 'lucide-react';

import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Checkbox } from '../../../components/ui/checkbox';
import { DateTimeRangePicker } from '../../../components/ui/date-range-picker';
import { Input } from '../../../components/ui/input';
import { cn } from '../../../lib/utils';

import { Equipment } from '../../../types/equipment';
import { Project, ProjectStatus } from '../../../types/project';
import { equipmentService } from '../../../services/equipment';
import { bookingsService } from '../../../services/bookings';
import { EquipmentPicker } from '../../equipment/components/EquipmentPicker';
import { useGlobalScanCapture } from '../hooks/useGlobalScanCapture';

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
  /** Called after the whole cart has been added and the page should close. */
  onDone: () => void;
}

const statusMap: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'success' }> = {
  [ProjectStatus.DRAFT]: { label: 'Черновик', variant: 'secondary' },
  [ProjectStatus.ACTIVE]: { label: 'Активен', variant: 'default' },
  [ProjectStatus.COMPLETED]: { label: 'Завершен', variant: 'success' },
  [ProjectStatus.CANCELLED]: { label: 'Отменен', variant: 'destructive' }
};

/** The last scan, kept on screen until the next scan or «×». */
interface ScanFeedback {
  kind: 'success' | 'info' | 'error';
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

function entryPeriod(entry: CartEntry, projectPeriod: string): string {
  if (entry.use_project_dates) return `Даты проекта · ${projectPeriod}`;
  if (entry.custom_start && entry.custom_end) {
    return formatPeriod(entry.custom_start, entry.custom_end);
  }
  return 'Свои даты не выбраны';
}

interface CartItemCardProps {
  entry: CartEntry;
  projectPeriod: string;
  error?: string;
  highlighted: boolean;
  onQuantity: (equipmentId: number, quantity: number) => void;
  onRemove: (equipmentId: number) => void;
  onToggleProjectDates: (equipmentId: number, useProjectDates: boolean) => void;
  onSetRange: (equipmentId: number, range: DateRange | undefined) => void;
  onUseCustomDates: (equipmentId: number) => void;
}

function CartItemCard({
  entry,
  projectPeriod,
  error,
  highlighted,
  onQuantity,
  onRemove,
  onToggleProjectDates,
  onSetRange,
  onUseCustomDates
}: CartItemCardProps) {
  const serialized = isSerialized(entry);

  return (
    <div
      data-testid={`cart-item-${entry.equipment_id}`}
      data-cart-focus={entry.equipment_id}
      tabIndex={-1}
      className={cn(
        'rounded-[9px] border bg-card p-2 text-xs',
        error && 'border-destructive/40 bg-red-50/40 shadow-[inset_3px_0_0_#ef4444]',
        highlighted && 'border-emerald-400 ring-2 ring-emerald-200'
      )}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold leading-snug">{entry.name}</div>
          <div className="mt-0.5 font-mono text-[10px] leading-snug text-muted-foreground">
            <div className="break-all">{entry.barcode}</div>
            {(entry.serial_number || entry.category_name) && (
              <div
                className="truncate"
                title={[
                  entry.serial_number ? `S/N ${entry.serial_number}` : '',
                  entry.category_name ?? ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {entry.serial_number ? `S/N ${entry.serial_number}` : ''}
                {entry.serial_number && entry.category_name ? ' · ' : ''}
                {entry.category_name ?? ''}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {serialized ? (
            <span className="text-[10px] text-muted-foreground">1 шт.</span>
          ) : (
            <>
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
            </>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-destructive"
            aria-label={`Удалить позицию: ${entry.name}`}
            onClick={() => onRemove(entry.equipment_id)}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      <div className="mt-1.5 space-y-1">
        <label className="flex items-center gap-2 text-[10.5px] text-muted-foreground">
          <Checkbox
            checked={entry.use_project_dates}
            aria-label={`Даты проекта для ${entry.name}`}
            onCheckedChange={(checked) =>
              onToggleProjectDates(entry.equipment_id, checked === true)
            }
          />
          {entry.use_project_dates
            ? `Даты проекта · ${projectPeriod}`
            : 'Свои даты'}
        </label>

        {!entry.use_project_dates && (
          <>
            <DateTimeRangePicker
              className="w-full"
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
            <p className="ml-5 text-[10px] leading-snug text-muted-foreground">
              Позиция будет забронирована только на этот период, а не на весь проект.
            </p>
          </>
        )}
      </div>

      {error && (
        <div className="mt-1.5 border-t border-dashed border-red-200 pt-1.5 text-[10.5px] leading-snug text-destructive">
          <div className="flex items-start gap-1.5">
            <AlertTriangle aria-hidden="true" className="mt-px h-3 w-3 shrink-0" />
            <span>{error}</span>
          </div>
          <div className="mt-1.5 flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-6 text-[10px]"
              onClick={() => onUseCustomDates(entry.equipment_id)}
            >
              Изменить даты
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 text-[10px]"
              onClick={() => onRemove(entry.equipment_id)}
            >
              Удалить
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ScanResultStripProps {
  feedback: ScanFeedback;
  projectPeriod: string;
  canShowInCart: boolean;
  onShowInCart: () => void;
  onClose: () => void;
}

function ScanResultStrip({
  feedback,
  projectPeriod,
  canShowInCart,
  onShowInCart,
  onClose
}: ScanResultStripProps) {
  const isError = feedback.kind === 'error';
  const Icon = isError ? AlertTriangle : CheckCircle2;

  return (
    <div
      data-testid="scan-result-strip"
      aria-live="polite"
      className={cn(
        'flex shrink-0 items-start gap-3 rounded-[10px] border bg-card px-3.5 py-3',
        isError
          ? 'border-destructive/40 shadow-[0_0_0_3px_rgba(239,68,68,.10)]'
          : 'border-emerald-200 shadow-[0_0_0_3px_rgba(34,197,94,.10)]'
      )}
    >
      <div
        className={cn(
          'flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg',
          isError ? 'bg-red-100 text-destructive' : 'bg-emerald-100 text-emerald-700'
        )}
      >
        <Icon aria-hidden="true" className="h-4 w-4" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-tight">
          {feedback.title}
          {feedback.quantity ? (
            <Badge variant="secondary" className="text-[10px]">
              {feedback.quantity} шт.
            </Badge>
          ) : null}
        </div>
        <div className="mt-1 break-all text-[11px] leading-snug text-muted-foreground">
          <code className="font-mono">{feedback.code}</code>
          {feedback.equipment?.serial_number
            ? ` · S/N ${feedback.equipment.serial_number}`
            : ''}
          {feedback.equipment?.category_name
            ? ` · ${feedback.equipment.category_name}`
            : ''}
        </div>
        {!isError && (
          <p className="mt-1.5 text-xs leading-snug text-neutral-700">
            Даты проекта: <b>{projectPeriod}</b>. Следующий скан заменит это сообщение.
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-start gap-1">
        {canShowInCart && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onShowInCart}>
            Показать в корзине
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground"
          aria-label="Скрыть сообщение"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export function AddEquipmentPanel({ project, onDone }: AddEquipmentPanelProps) {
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

  const projectPeriod = formatPeriod(project.start_date, project.end_date);
  const projectStatus = statusMap[project.status] ?? {
    label: project.status,
    variant: 'secondary' as const
  };
  const clientName = project.client_name ?? project.client?.name;
  const projectPositions = project.bookings?.length ?? 0;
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

  // Scanning adds straight to the cart — the same immediate feedback the legacy
  // project page gave, without a round trip through the search results.
  const lookupAndAdd = async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed || isLookingUp) return;

    setIsLookingUp(true);
    try {
      const equipment = await equipmentService.getByBarcode(trimmed);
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
    onScan: (scanned) => {
      setBarcode('');
      void lookupAndAdd(scanned);
    },
    onInvalid: (scanned) => {
      setBarcode('');
      toast.error(`Не удалось распознать штрихкод: ${scanned}`);
    }
  });

  const handleSubmit = async () => {
    if (!entries.length) return;

    const submitted = entries;
    setIsSubmitting(true);
    try {
      const result = await addEquipmentBatchToProject({
        entries: submitted,
        projectId: project.id,
        clientId: project.client_id,
        projectStart: project.start_date,
        projectEnd: project.end_date,
        existingBookings: project.bookings ?? [],
        deps: {
          checkAvailability: (id, start, end) =>
            equipmentService.checkAvailability(id, start, end),
          createBooking: (data) => bookingsService.create(data),
          updateBooking: (id, data) => bookingsService.update(id, data)
        }
      });

      // One refresh after the whole batch, as the legacy flow did.
      await queryClient.invalidateQueries({ queryKey: ['project', project.id] });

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

      if (result.successCount > 0) {
        toast.warning(
          `Добавлено ${result.successCount} из ${submitted.length}. Не удалось: ${result.errorCount}`
        );
      } else {
        toast.error(
          `Не удалось добавить ни одной позиции: ${result.errors[0]?.message ?? ''}`
        );
      }
    } catch (error) {
      // Per-position failures are collected inside the batch, so reaching here
      // means the batch itself broke — surface it instead of leaving the page
      // silently stuck.
      toast.error('Ошибка при добавлении оборудования в проект');
      console.error(error);
    } finally {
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
        start: project.start_date,
        end: project.end_date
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
        start: project.start_date,
        end: project.end_date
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
  const breakdown = cartBreakdown(entries, project.start_date, project.end_date);
  const hasFailures = Object.keys(failedReasons).length > 0;
  const submitLabel = hasFailures && entries.length
    ? `Повторить для ${entries.length} ${positionsGenitive(entries.length)}`
    : entries.length
      ? `Добавить в проект · ${entries.length}`
      : 'Добавить в проект';

  const scanChip =
    lastScan?.kind === 'error'
      ? 'Скан не удался'
      : lastScan?.quantity
        ? `Добавлено · ${lastScan.quantity} шт.`
        : 'Сканер готов';

  const cartBody = (
    <>
      {lastResult && lastResult.addedNames.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[10.5px] leading-snug text-emerald-700">
          <Check aria-hidden="true" className="mt-px h-3 w-3 shrink-0" />
          <span>
            <b className="font-semibold">Добавлено:</b> {lastResult.addedNames.join(' · ')}
          </span>
        </div>
      )}

      {entries.map((entry) => (
        <CartItemCard
          key={entry.equipment_id}
          entry={entry}
          projectPeriod={projectPeriod}
          error={failedReasons[entry.equipment_id]}
          highlighted={highlightedId === entry.equipment_id}
          onQuantity={handleQuantity}
          onRemove={handleRemove}
          onToggleProjectDates={handleToggleProjectDates}
          onSetRange={handleSetRange}
          onUseCustomDates={handleUseCustomDates}
        />
      ))}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* The main action of the warehouse worker: a full-width scan bar. */}
      <div className="shrink-0">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void lookupAndAdd(barcode);
          }}
          className="flex h-14 items-center gap-3 rounded-[10px] border-[1.5px] border-neutral-900 bg-card px-3.5"
        >
          <Barcode aria-hidden="true" className="h-5 w-5 shrink-0" />
          <label htmlFor="equipment-scan-input" className="sr-only">
            Штрихкод оборудования
          </label>
          <Input
            autoFocus
            id="equipment-scan-input"
            name="barcode"
            data-testid="scan-input"
            className="h-8 flex-1 border-0 bg-transparent px-0 text-sm shadow-none"
            placeholder="Сканируйте или введите штрихкод — позиция сразу попадёт в корзину"
            value={barcode}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            onChange={(event) => setBarcode(event.target.value)}
          />
          <kbd className="hidden shrink-0 rounded border border-neutral-200 border-b-2 bg-neutral-50 px-1.5 py-0.5 text-[10.5px] text-muted-foreground sm:block">
            Enter
          </kbd>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px]',
              lastScan?.kind === 'error'
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
            )}
          >
            {isLookingUp ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <i className="block h-1.5 w-1.5 rounded-full bg-current" />
            )}
            {isLookingUp ? 'Поиск…' : scanChip}
          </span>
          <Button
            type="submit"
            size="sm"
            className="h-8 shrink-0"
            disabled={isLookingUp || !barcode.trim()}
          >
            {isLookingUp ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Найти'}
          </Button>
        </form>
        <p className="mx-0.5 mt-1 text-[11px] text-muted-foreground">
          <ScanLine aria-hidden="true" className="mr-1 inline h-3 w-3" />
          Скан и ручной ввод штрихкода добавляют позицию в корзину. Каталог ниже ищет по названию.
        </p>
      </div>

      {lastScan && (
        <ScanResultStrip
          feedback={lastScan}
          projectPeriod={projectPeriod}
          canShowInCart={Boolean(
            lastScan.equipment && entries.some((entry) => entry.equipment_id === lastScan.equipment?.id)
          )}
          onShowInCart={showInCart}
          onClose={() => setLastScan(null)}
        />
      )}

      {lastResult && (
        <div
          data-testid="add-equipment-result-banner"
          role="status"
          aria-live="polite"
          className="flex shrink-0 items-center gap-3 rounded-[10px] border border-amber-500/60 bg-amber-500/10 px-3.5 py-2.5"
        >
          <div className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <AlertTriangle aria-hidden="true" className="h-4 w-4" />
          </div>
          <p className="flex-1 text-xs leading-snug text-neutral-700">
            <b className="font-semibold text-neutral-900">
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

      <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[minmax(0,56fr)_minmax(0,44fr)] xl:gap-6 min-[1440px]:grid-cols-[minmax(0,1fr)_488px]">
        {/* Catalogue */}
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[10px] border bg-card">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold">
              Каталог
              <Badge variant="secondary" className="text-[10px]">
                Свободное
              </Badge>
            </div>
            <span className="truncate text-[11px] text-muted-foreground">
              поиск по названию и коду
            </span>
          </div>
          <div className="min-h-0 flex-1 p-2">
            <EquipmentPicker onAdd={push} inCartIds={inCartIds} />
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
              <Badge variant="secondary" className="text-[10px]">
                {entries.length}
              </Badge>
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 text-[10px]"
              disabled={!entries.length || isSubmitting}
              onClick={handleClear}
            >
              Очистить
            </Button>
          </div>

          <div className="shrink-0 border-b bg-muted/20 px-3 py-2 text-xs leading-snug">
            <div className="flex flex-wrap items-center gap-1.5">
              В проект <b>«{project.name}»</b>
              <Badge variant={projectStatus.variant} className="text-[10px]">
                {projectStatus.label}
              </Badge>
            </div>
            <div className="mt-0.5 text-[10.5px] text-muted-foreground">
              {projectPeriod} · уже {projectPositions} {positionsWord(projectPositions)}
              {clientName ? ` · ${clientName}` : ''}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
            {entries.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-6 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
                  <PackageOpen aria-hidden="true" className="h-5 w-5" />
                </div>
                <div className="text-[13px] font-semibold">Корзина пуста</div>
                <p className="max-w-[280px] text-[11.5px] leading-snug text-muted-foreground">
                  Отсканируйте штрихкод или добавьте позицию из каталога — она появится здесь.
                </p>
                <ol className="mt-2 flex w-full flex-col gap-1.5 text-left text-[11px] text-neutral-600">
                  <li><b className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-muted text-[9.5px]">1</b>Скан или «+» в каталоге</li>
                  <li><b className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-muted text-[9.5px]">2</b>Проверьте даты позиции</li>
                  <li><b className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-muted text-[9.5px]">3</b>Добавьте в проект одной операцией</li>
                </ol>
                <div className="mt-1 text-[10px] leading-snug text-muted-foreground">
                  Даты берутся из проекта: {projectPeriod}.
                  <br />
                  Лимиты: {MAX_CART_ITEMS} позиций, {MAX_QUANTITY_PER_ITEM} шт. на несерийную.
                </div>
              </div>
            ) : (
              cartBody
            )}
          </div>

          {entries.length > 0 && (
          <div className="shrink-0 space-y-1.5 border-t bg-muted/20 px-3 py-2.5">
            <div className="flex flex-wrap items-baseline gap-1 text-xs text-neutral-600">
              <b className="text-base font-bold leading-none text-foreground">
                {breakdown.positions}
              </b>{' '}
              {positionsWord(breakdown.positions)}
              <span className="text-neutral-300">·</span>
              <b className="text-base font-bold leading-none text-foreground">
                {totalUnits}
              </b>{' '}
              шт.
            </div>
            {breakdown.serializedPositions > 0 && (
              <div className="text-[10.5px] leading-snug text-muted-foreground">
                Серийные: {breakdown.serializedPositions}{' '}
                {positionsWord(breakdown.serializedPositions)} по 1 шт.
                {breakdown.nonSerializedPositions > 0 && (
                  <>
                    {' '}· {breakdown.nonSerializedPositions === 1 ? 'несерийная' : 'несерийные'}:{' '}
                    {breakdown.nonSerializedPositions}{' '}
                    {positionsWord(breakdown.nonSerializedPositions)},{' '}
                    {breakdown.nonSerializedUnits} шт.
                  </>
                )}
              </div>
            )}
            {breakdown.serializedPositions === 0 && breakdown.nonSerializedPositions > 0 && (
              <div className="text-[10.5px] leading-snug text-muted-foreground">
                Несерийные: {breakdown.nonSerializedPositions}{' '}
                {positionsWord(breakdown.nonSerializedPositions)},{' '}
                {breakdown.nonSerializedUnits} шт.
              </div>
            )}
            <div className="text-[10.5px] leading-snug text-muted-foreground">
              По датам проекта: {breakdown.projectDatePositions}{' '}
              {positionsWord(breakdown.projectDatePositions)}
              {breakdown.customDatePositions > 0 && (
                <> · по своим датам: {breakdown.customDatePositions}</>
              )}
            </div>
            <div className="rounded-md border bg-card px-2 py-1.5 text-[11px] leading-snug text-neutral-600">
              {breakdown.customDatePositions === 0
                ? `После добавления ${breakdown.positions === 1 ? 'позиция появится' : 'позиции появятся'} в проекте на периоде ${projectPeriod}.`
                : `Позиции по датам проекта получат период ${projectPeriod}; позиции со своими датами — свой период.`}
            </div>
            <div className="text-[10px] leading-snug text-muted-foreground">
              Стоимость здесь не рассчитывается: батч создаёт бронирования с суммой 0.
            </div>
          </div>
          )}

          <div className="shrink-0 space-y-1.5 border-t px-3 py-2.5">
            <Button
              className="w-full"
              data-testid="add-to-project"
              disabled={!entries.length || isSubmitting}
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
            <div className="text-center text-[10px] leading-snug text-muted-foreground">
              {hasFailures
                ? 'Или измените даты у позиции и отправьте снова'
                : entries.length
                  ? 'Доступность серийных позиций проверим при добавлении: недоступные останутся в корзине с причиной'
                  : 'Кнопка станет активной, когда в корзине появится первая позиция'}
            </div>
          </div>
        </aside>
      </div>

      {/* 1024–1279 px: the cart becomes a bottom dock so the catalogue keeps
          the full width. */}
      <div data-testid="cart-dock" className="shrink-0 rounded-[10px] border bg-card xl:hidden">
        <div className="flex h-[54px] items-center gap-2 px-3.5">
          <div className="flex shrink-0 items-center gap-1.5 text-xs font-semibold">
            Корзина
            <Badge variant="secondary" className="text-[10px]">
              {entries.length}
            </Badge>
          </div>
          <div className="min-w-0 truncate text-[11px] text-muted-foreground">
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
            disabled={!entries.length || isSubmitting}
            onClick={() => void handleSubmit()}
          >
            {isSubmitting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              `Добавить в проект${entries.length ? ` · ${entries.length}` : ''}`
            )}
          </Button>
        </div>

        {dockOpen && (
          <div id="cart-dock-body" className="max-h-[40vh] space-y-1.5 overflow-auto px-3.5 pb-2.5">
            {entries.length === 0 ? (
              <p className="py-3 text-center text-[11px] text-muted-foreground">
                Корзина пуста. Отсканируйте штрихкод или добавьте позицию из каталога.
              </p>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.equipment_id}
                  data-cart-focus={entry.equipment_id}
                  tabIndex={-1}
                  className={cn(
                    'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5',
                    failedReasons[entry.equipment_id] && 'border-destructive/40 bg-red-50/40',
                    highlightedId === entry.equipment_id && 'border-emerald-400 ring-2 ring-emerald-200'
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate text-[11.5px] font-semibold leading-tight">
                      {entry.name}
                    </div>
                    <div className="truncate font-mono text-[9.5px] text-muted-foreground">
                      {entry.barcode}
                      {entry.serial_number ? ` · S/N ${entry.serial_number}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {isSerialized(entry) ? (
                      <span className="whitespace-nowrap text-[10.5px] text-muted-foreground">
                        1 шт.
                      </span>
                    ) : (
                      <>
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-6 w-6"
                          aria-label={`Уменьшить количество: ${entry.name}`}
                          onClick={() => handleQuantity(entry.equipment_id, entry.quantity - 1)}
                        >
                          <Minus className="h-2.5 w-2.5" />
                        </Button>
                        <span className="w-4 text-center text-[10.5px]">{entry.quantity}</span>
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-6 w-6"
                          aria-label={`Увеличить количество: ${entry.name}`}
                          disabled={entry.quantity >= MAX_QUANTITY_PER_ITEM}
                          onClick={() => handleQuantity(entry.equipment_id, entry.quantity + 1)}
                        >
                          <Plus className="h-2.5 w-2.5" />
                        </Button>
                      </>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6 text-destructive"
                      aria-label={`Удалить позицию: ${entry.name}`}
                      onClick={() => handleRemove(entry.equipment_id)}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-600">
                    <Checkbox
                      checked={entry.use_project_dates}
                      aria-label={`Даты проекта для ${entry.name}`}
                      onCheckedChange={(checked) =>
                        handleToggleProjectDates(entry.equipment_id, checked === true)
                      }
                    />
                    {entry.use_project_dates ? 'Даты проекта' : entryPeriod(entry, projectPeriod)}
                  </div>
                  {failedReasons[entry.equipment_id] && (
                    <p className="col-span-2 border-t border-dashed border-red-200 pt-1 text-[10px] leading-snug text-destructive">
                      {failedReasons[entry.equipment_id]}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
