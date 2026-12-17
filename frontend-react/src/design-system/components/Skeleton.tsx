import type { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn('motion-safe:animate-pulse rounded-md bg-muted', className)}
      {...props}
    />
  );
}

interface TableSkeletonProps {
  rows?: number;
  columns?: number;
  className?: string;
}

export function TableSkeleton({ rows = 5, columns = 4, className }: TableSkeletonProps) {
  return (
    <div aria-hidden="true" className={cn('space-y-2 p-4', className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={`row-${row}`} className="flex items-center gap-4">
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton
              key={`cell-${row}-${column}`}
              className={cn('h-4 flex-1', column === 0 && 'basis-1/3')}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn('space-y-3 rounded-lg border bg-card p-4', className)}
    >
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-3 w-20" />
    </div>
  );
}
