import { PageHeader } from '../components/PageHeader';
import { DensityToggle } from '../density/DensityToggle';
import { ThemeToggle } from '../theme/ThemeToggle';
import { ComponentsSection } from './ComponentsSection';
import { FoundationsSection } from './FoundationsSection';
import { PatternsSection } from './PatternsSection';

const anchors = [
  { href: '#foundations', label: 'Основания' },
  { href: '#components', label: 'Компоненты' },
  { href: '#patterns', label: 'Паттерны' },
];

export default function DesignSystemPage() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 pb-16">
      <PageHeader
        title="Дизайн-система"
        description="Токены, компоненты и паттерны интерфейса CINERENTAL. Тема и плотность переключаются без перезагрузки."
        meta={
          <>
            <span>Версия 1.0</span>
            <span>Tailwind 3.4 · Radix UI · shadcn/ui</span>
            <span>Тема: системная с ручным переключением</span>
          </>
        }
        actions={
          <>
            <DensityToggle />
            <ThemeToggle />
          </>
        }
      />

      <nav aria-label="Разделы дизайн-системы" className="flex flex-wrap gap-2">
        {anchors.map((anchor) => (
          <a
            key={anchor.href}
            href={anchor.href}
            className="rounded-md border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {anchor.label}
          </a>
        ))}
      </nav>

      <FoundationsSection />
      <ComponentsSection />
      <PatternsSection />

      <footer className="border-t pt-4 text-xs text-muted-foreground">
        Источники: <code>src/design-system/tokens.css</code>,{' '}
        <code>src/design-system/components</code>, <code>tailwind.config.cjs</code>. Подключение
        темы и плотности — в <code>src/main.tsx</code>.
      </footer>
    </div>
  );
}
