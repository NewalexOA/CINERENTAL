import { Check, ChevronsUpDown } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../../components/ui/command';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { cn } from '../../../lib/utils';

export interface ClientOption {
  id: number;
  name: string;
}

export interface ClientComboboxProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clients?: ClientOption[];
  selectedId?: number | null;
  selectedName?: string;
  onSelect: (client: ClientOption) => void;
  loading?: boolean;
  error?: boolean;
  disabled?: boolean;
  triggerLabel: string;
  triggerClassName?: string;
  /** Trigger text shown when no client is selected. */
  placeholder?: string;
  /** Placeholder of the search input inside the popover. */
  searchPlaceholder?: string;
  testId?: string;
}

/**
 * Searchable client picker built on the shared Popover + Command pattern used
 * across the project pages. The current selection stays selectable even when
 * it is absent from the loaded list (for example an archived contact).
 */
export function ClientCombobox({
  open,
  onOpenChange,
  clients,
  selectedId = null,
  selectedName,
  onSelect,
  loading = false,
  error = false,
  disabled = false,
  triggerLabel,
  triggerClassName,
  placeholder = 'Поиск клиента...',
  searchPlaceholder = 'Поиск клиента...',
  testId,
}: ClientComboboxProps) {
  const selectedMissing =
    selectedId !== null &&
    Boolean(selectedName) &&
    !(clients ?? []).some((client) => client.id === selectedId);

  const renderItem = (client: ClientOption) => (
    <CommandItem
      key={client.id}
      value={`${client.id}-${client.name}`}
      onSelect={() => onSelect(client)}
      className="text-xs"
    >
      <Check
        className={cn(
          'mr-2 h-3 w-3 shrink-0',
          selectedId === client.id ? 'opacity-100' : 'opacity-0',
        )}
      />
      {client.name}
    </CommandItem>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled && next) return;
        onOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          role="combobox"
          aria-label={triggerLabel}
          aria-expanded={open}
          disabled={disabled}
          data-testid={testId}
          className={cn(
            'h-auto min-h-0 justify-start gap-1 px-1 py-0 text-xs font-medium text-foreground hover:bg-muted/50',
            triggerClassName,
          )}
        >
          <span className="truncate">{selectedName || placeholder}</span>
          <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[220px] p-0" align="start">
        <Command>
          <CommandInput placeholder={searchPlaceholder} className="h-8 text-xs" />
          <CommandList className="max-h-[220px]">
            {loading && (
              <div
                data-testid="clients-loading"
                className="py-3 text-center text-xs text-muted-foreground"
              >
                Загрузка клиентов...
              </div>
            )}
            {error && (
              <div
                data-testid="clients-error"
                className="p-2 text-xs text-destructive"
              >
                Не удалось загрузить список клиентов
              </div>
            )}
            {!loading && !error && (
              <>
                <CommandEmpty className="py-3 text-center text-xs">
                  Клиент не найден
                </CommandEmpty>
                <CommandGroup>
                  {selectedMissing &&
                    renderItem({ id: selectedId as number, name: selectedName as string })}
                  {(clients ?? []).map(renderItem)}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
