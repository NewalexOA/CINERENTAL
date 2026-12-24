import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface PageHeaderProps {
  title: ReactNode;
  /** Plain-text fallback for the heading title attribute. */
  titleText?: string;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  titleText,
  description,
  meta,
  actions,
  className,
}: PageHeaderProps) {
  const titleAttribute =
    titleText ?? (typeof title === 'string' ? title : undefined);

  return (
    <header className={cn('@container', className)}>
      <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-start @2xl:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="truncate text-xl font-semibold tracking-tight text-foreground" title={titleAttribute}>
            {title}
          </h1>
          {description ? (
            <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>
          ) : null}
          {meta ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {meta}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 @2xl:justify-end">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
