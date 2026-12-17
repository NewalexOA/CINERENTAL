import { cn } from '@/lib/utils';
import { Section } from './Section';

interface TokenSwatch {
  name: string;
  className: string;
}

const surfaceTokens: TokenSwatch[] = [
  { name: 'background', className: 'bg-background' },
  { name: 'card', className: 'bg-card' },
  { name: 'popover', className: 'bg-popover' },
  { name: 'muted', className: 'bg-muted' },
  { name: 'secondary', className: 'bg-secondary' },
  { name: 'accent', className: 'bg-accent' },
  { name: 'primary', className: 'bg-primary' },
  { name: 'foreground', className: 'bg-foreground' },
];

const statusTokens: TokenSwatch[] = [
  { name: 'success', className: 'bg-success' },
  { name: 'success-subtle', className: 'bg-success-subtle' },
  { name: 'warning', className: 'bg-warning' },
  { name: 'warning-subtle', className: 'bg-warning-subtle' },
  { name: 'destructive', className: 'bg-destructive' },
  { name: 'destructive-subtle', className: 'bg-destructive-subtle' },
  { name: 'info', className: 'bg-info' },
  { name: 'info-subtle', className: 'bg-info-subtle' },
];

const chartTokens: TokenSwatch[] = [
  { name: 'chart-1', className: 'bg-chart-1' },
  { name: 'chart-2', className: 'bg-chart-2' },
  { name: 'chart-3', className: 'bg-chart-3' },
  { name: 'chart-4', className: 'bg-chart-4' },
  { name: 'chart-5', className: 'bg-chart-5' },
];

const typeScale = [
  { label: 'text-3xl', className: 'text-3xl font-semibold tracking-tight', sample: 'Аренда оборудования' },
  { label: 'text-2xl', className: 'text-2xl font-semibold tracking-tight', sample: 'Проект «Северный ветер»' },
  { label: 'text-xl', className: 'text-xl font-semibold tracking-tight', sample: 'Оборудование и категории' },
  { label: 'text-lg', className: 'text-lg font-semibold', sample: 'Бронирования на неделю' },
  { label: 'text-base', className: 'text-base', sample: 'Основной текст интерфейса' },
  { label: 'text-sm', className: 'text-sm', sample: 'Подписи полей и ячеек таблицы' },
  { label: 'text-xs', className: 'text-xs', sample: 'Метаданные, единицы измерения, подсказки' },
];

const spacing = [
  { name: '1', className: 'w-1' },
  { name: '2', className: 'w-2' },
  { name: '3', className: 'w-3' },
  { name: '4', className: 'w-4' },
  { name: '6', className: 'w-6' },
  { name: '8', className: 'w-8' },
  { name: '12', className: 'w-12' },
  { name: '16', className: 'w-16' },
];

const radii = [
  { name: 'sm', className: 'rounded-sm' },
  { name: 'md', className: 'rounded-md' },
  { name: 'lg', className: 'rounded-lg' },
  { name: 'xl', className: 'rounded-xl' },
  { name: 'full', className: 'rounded-full' },
];

const elevations = [
  { name: 'shadow-elevation-xs', className: 'shadow-elevation-xs' },
  { name: 'shadow-elevation-sm', className: 'shadow-elevation-sm' },
  { name: 'shadow-elevation-md', className: 'shadow-elevation-md' },
  { name: 'shadow-elevation-lg', className: 'shadow-elevation-lg' },
];

function SwatchGroup({ title, tokens }: { title: string; tokens: TokenSwatch[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {tokens.map((token) => (
          <div key={token.name}>
            <div className={cn('h-12 rounded-md border', token.className)} />
            <code className="mt-1 block truncate text-[0.6875rem] text-muted-foreground">
              --{token.name}
            </code>
          </div>
        ))}
      </div>
    </div>
  );
}

export function FoundationsSection() {
  return (
    <Section
      id="foundations"
      title="Основания"
      description="Токены палитры, типографики, формы и движения. Значения живут в src/design-system/tokens.css."
    >
      <div className="space-y-6">
        <div className="min-w-0 rounded-lg border bg-card p-4">
          <SwatchGroup title="Поверхности и текст" tokens={surfaceTokens} />
          <div className="mt-6">
            <SwatchGroup title="Семантика статусов" tokens={statusTokens} />
          </div>
          <div className="mt-6">
            <SwatchGroup title="Графики" tokens={chartTokens} />
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 rounded-lg border bg-card p-4">
            <h3 className="mb-3 text-sm font-semibold">Типографика</h3>
            <div className="space-y-2">
              {typeScale.map((item) => (
                <div key={item.label} className="flex items-baseline justify-between gap-4 border-b pb-2 last:border-0 last:pb-0">
                  <span className={cn('min-w-0 truncate', item.className)}>{item.sample}</span>
                  <code className="shrink-0 text-[0.6875rem] text-muted-foreground">{item.label}</code>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Числа в таблицах и KPI набираются с <code>tabular-nums</code>, чтобы колонки не «плясали».
            </p>
          </div>

          <div className="min-w-0 space-y-4">
            <div className="min-w-0 rounded-lg border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Отступы</h3>
              <div className="space-y-2">
                {spacing.map((item) => (
                  <div key={item.name} className="flex items-center gap-3">
                    <div className={cn('h-2 rounded bg-primary/70', item.className)} />
                    <code className="text-[0.6875rem] text-muted-foreground">{item.name}</code>
                  </div>
                ))}
              </div>
            </div>

            <div className="min-w-0 rounded-lg border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Радиусы</h3>
              <div className="flex flex-wrap items-end gap-3">
                {radii.map((item) => (
                  <div key={item.name} className="text-center">
                    <div className={cn('h-12 w-12 border bg-muted', item.className)} />
                    <code className="mt-1 block text-[0.6875rem] text-muted-foreground">{item.name}</code>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 rounded-lg border bg-card p-4">
            <h3 className="mb-3 text-sm font-semibold">Тени</h3>
            <div className="grid grid-cols-2 gap-3">
              {elevations.map((item) => (
                <div
                  key={item.name}
                  className={cn('rounded-lg border bg-card p-3 text-xs', item.className)}
                >
                  <code className="text-[0.6875rem] text-muted-foreground">{item.name}</code>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Тень — вспомогательный слой. Границы карточек и полей остаются видимыми без неё.
            </p>
          </div>

          <div className="min-w-0 rounded-lg border bg-card p-4">
            <h3 className="mb-3 text-sm font-semibold">Движение</h3>
            <dl className="space-y-1 text-xs">
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">--duration-fast</dt><dd><code>120ms</code></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">--duration-base</dt><dd><code>180ms</code></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">--duration-slow</dt><dd><code>280ms</code></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">--ease-standard</dt><dd><code>cubic-bezier(0.2, 0, 0, 1)</code></dd></div>
            </dl>
            <button
              type="button"
              className="mt-3 h-9 rounded-md border bg-background px-3 text-xs transition-colors [transition-duration:var(--duration-base)] hover:bg-primary hover:text-primary-foreground"
            >
              Наведите курсор
            </button>
            <p className="mt-3 text-xs text-muted-foreground">
              При <code>prefers-reduced-motion: reduce</code> анимации и переходы отключаются глобально.
            </p>
          </div>
        </div>
      </div>
    </Section>
  );
}
