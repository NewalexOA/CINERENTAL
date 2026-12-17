import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface ToolbarProps {
  search?: ReactNode;
  filters?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function Toolbar({ search, filters, actions, className }: ToolbarProps) {
  return (
    <div className={cn('@container', className)}>
      <div className="flex flex-wrap items-center gap-2 @3xl:flex-nowrap">
        {search ? <div className="min-w-0 flex-1 basis-48">{search}</div> : null}
        {filters ? (
          <div className="flex flex-wrap items-center gap-2">{filters}</div>
        ) : null}
        {actions ? (
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </div>
  );
}
