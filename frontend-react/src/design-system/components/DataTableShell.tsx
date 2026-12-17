import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { EmptyState } from './EmptyState';
import { TableSkeleton } from './Skeleton';

interface DataTableShellProps {
  children?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  isLoading?: boolean;
  isEmpty?: boolean;
  empty?: ReactNode;
  skeletonRows?: number;
  skeletonColumns?: number;
  ariaLabel?: string;
  className?: string;
}

export function DataTableShell({
  children,
  toolbar,
  footer,
  isLoading = false,
  isEmpty = false,
  empty,
  skeletonRows = 5,
  skeletonColumns = 4,
  ariaLabel,
  className,
}: DataTableShellProps) {
  return (
    <section
      aria-label={ariaLabel}
      aria-busy={isLoading || undefined}
      className={cn(
        'overflow-hidden rounded-lg border bg-card text-card-foreground shadow-elevation-xs',
        className,
      )}
    >
      {toolbar ? <div className="border-b bg-card p-3">{toolbar}</div> : null}
      {isLoading ? (
        <TableSkeleton rows={skeletonRows} columns={skeletonColumns} />
      ) : isEmpty ? (
        <div className="p-4">
          {empty ?? (
            <EmptyState
              compact
              title="Нет данных"
              description="Измените фильтры или добавьте запись."
            />
          )}
        </div>
      ) : (
        <div className="relative overflow-x-auto">{children}</div>
      )}
      {footer ? <div className="border-t bg-card">{footer}</div> : null}
    </section>
  );
}
