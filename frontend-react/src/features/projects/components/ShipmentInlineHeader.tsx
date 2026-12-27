import { AlertTriangle, Loader2 } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import type { ShipmentBooking, ShipmentDateConflict } from '../../../types/shipment';
import { formatPeriod } from '../utils/addEquipmentSummary';
import { conflictReasonLabel } from '../utils/shipmentHeader';
import { ClientCombobox, type ClientOption } from './ClientCombobox';
import { InlineEditableText } from './InlineEditableText';
import { InlinePeriodPicker } from './InlinePeriodPicker';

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

export interface ShipmentInlineHeaderNameProps {
  value: string;
  onSave: (next: string) => Promise<void>;
  disabled?: boolean;
  requiredMessage?: string;
  onInvalid?: (message: string) => void;
}

export interface ShipmentInlineHeaderContactProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clients?: ClientOption[];
  selectedId: number | null;
  selectedName?: string;
  onSelect: (client: ClientOption) => void;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  saving?: boolean;
  disabled?: boolean;
}

export interface ShipmentInlineHeaderPeriodProps {
  start: string | null;
  end: string | null;
  onSave: (start: string | null, end: string | null) => Promise<void>;
  validate: (start: string | null, end: string | null) => string | null;
  allowClear?: boolean;
  disabled?: boolean;
  locked?: boolean;
  lockedText?: string;
}

export interface ShipmentInlineHeaderNotesProps {
  value: string;
  onSave: (next: string) => Promise<void>;
  disabled?: boolean;
  /** Text shown when notes are empty; defaults to «Добавить заметки». */
  emptyText?: string;
}

export interface ShipmentInlineHeaderProps {
  title: string;
  projectName: string;
  name: ShipmentInlineHeaderNameProps;
  contact: ShipmentInlineHeaderContactProps;
  period: ShipmentInlineHeaderPeriodProps;
  notes: ShipmentInlineHeaderNotesProps;
  conflicts?: ShipmentDateConflict[];
  bookings?: ShipmentBooking[];
  headerTestId?: string;
  leftTestId?: string;
  projectTestId?: string;
  metaTestId?: string;
}

/**
 * Unified two-column inline header for «Добавить оборудование», «Новая
 * отгрузка» and «Приёмка»: title, project and inline client/shipment/period
 * metadata on the left, inline notes on the right. Status badges and position
 * counters are intentionally absent.
 */
export function ShipmentInlineHeader({
  title,
  projectName,
  name,
  contact,
  period,
  notes,
  conflicts = [],
  bookings = [],
  headerTestId = 'shipment-editor-header',
  leftTestId,
  projectTestId = 'shipment-header-project',
  metaTestId = 'shipment-header-meta',
}: ShipmentInlineHeaderProps) {
  return (
    <header
      className="shrink-0 rounded-[10px] border bg-card p-3.5"
      data-testid={headerTestId}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr] sm:items-start sm:gap-0">
        <div className="min-w-0" data-testid={leftTestId}>
          <h1 className="text-xl font-bold tracking-tight">{title}</h1>
          <div
            className="mt-1 text-sm text-muted-foreground"
            data-testid={projectTestId}
          >
            Проект:{' '}
            <span className="font-semibold text-foreground">{projectName}</span>
          </div>
          <div
            className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground"
            data-testid={metaTestId}
          >
            <span className="inline-flex items-baseline gap-1">
              Клиент:
              <ClientCombobox
                open={contact.open}
                onOpenChange={contact.onOpenChange}
                clients={contact.clients}
                selectedId={contact.selectedId}
                selectedName={contact.selectedName}
                onSelect={contact.onSelect}
                loading={contact.loading}
                error={Boolean(contact.error)}
                disabled={contact.disabled}
                triggerLabel="Клиент"
                triggerClassName="font-medium text-foreground"
                testId="shipment-contact"
              />
              {contact.saving && <SavingIndicator testId="shipment-contact-saving" />}
            </span>
            <span className="inline-flex items-baseline gap-1">
              Отгрузка:
              <InlineEditableText
                value={name.value}
                onSave={name.onSave}
                label="Название отгрузки"
                placeholder="Например: Камера 1"
                required
                requiredMessage={name.requiredMessage ?? 'Введите название отгрузки'}
                onInvalid={name.onInvalid}
                disabled={name.disabled}
                displayClassName="font-medium text-foreground"
                inputClassName="h-7 w-56 max-w-full text-xs"
                testId="shipment-name"
                savingTestId="shipment-name-saving"
              />
            </span>
            <span className="inline-flex items-baseline gap-1">
              Период отгрузки:
              <InlinePeriodPicker
                label="Даты отгрузки"
                start={period.start}
                end={period.end}
                onSave={period.onSave}
                validate={period.validate}
                allowClear={period.allowClear}
                disabled={period.disabled}
                triggerClassName="font-medium text-foreground"
                testId="shipment-period"
                savingTestId="shipment-period-saving"
              >
                {formatPeriod(period.start, period.end)}
              </InlinePeriodPicker>
            </span>
          </div>
          {contact.error && (
            <div
              className="mt-1 flex items-center justify-between gap-2 text-[0.6875rem] text-destructive"
              data-testid="shipment-clients-error"
            >
              <span>Не удалось загрузить клиентов</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto px-1 py-0 text-[0.6875rem]"
                disabled={contact.loading}
                onClick={contact.onRetry}
              >
                Повторить
              </Button>
            </div>
          )}
          {period.locked && (
            <p
              className="mt-1 text-[0.6875rem] leading-snug text-muted-foreground"
              data-testid="shipment-period-locked"
            >
              {period.lockedText ?? 'Даты нельзя изменить для отгрузки в этом статусе.'}
            </p>
          )}
        </div>

        <div
          className="min-w-0 border-t border-border pt-3 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0"
          data-testid="shipment-header-notes"
        >
          <div className="text-[0.6875rem] font-medium leading-none text-muted-foreground">
            Заметки
          </div>
          <div className="mt-1.5">
            <InlineEditableText
              value={notes.value}
              onSave={notes.onSave}
              label="Заметки"
              placeholder="Заметки отгрузки"
              emptyText={notes.emptyText ?? 'Добавить заметки'}
              multiline
              disabled={notes.disabled}
              displayClassName="block w-full whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground"
              inputClassName="min-h-[60px] w-full min-w-0 text-xs"
              testId="shipment-notes"
              savingTestId="shipment-notes-saving"
            />
          </div>
        </div>
      </div>

      {conflicts.length > 0 && (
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
              {conflicts.map((conflict) => {
                const booking =
                  bookings.find((item) => item.id === conflict.booking_id) ??
                  bookings.find((item) => item.equipment_id === conflict.equipment_id);
                const equipmentName =
                  booking?.equipment_name ?? `Позиция №${conflict.booking_id}`;
                return (
                  <li key={conflict.booking_id}>
                    {equipmentName}: {conflictReasonLabel(conflict.reason)}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </header>
  );
}
