import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useDensity, type Density } from './context';

const options: Array<{ value: Density; label: string }> = [
  { value: 'comfortable', label: 'Обычная' },
  { value: 'compact', label: 'Компактная' },
];

export function DensityToggle({ className }: { className?: string }) {
  const { density, setDensity } = useDensity();

  return (
    <div
      role="group"
      aria-label="Плотность интерфейса"
      className={cn('inline-flex items-center gap-0.5 rounded-md border bg-muted/40 p-0.5', className)}
    >
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          size="sm"
          variant="ghost"
          className={cn(
            'h-7 px-2 text-xs',
            density === option.value &&
              'bg-background text-foreground shadow-elevation-xs hover:bg-background',
          )}
          aria-pressed={density === option.value}
          onClick={() => setDensity(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}
