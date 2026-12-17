import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { StatusTone } from './StatusBadge';

type TrendDirection = 'up' | 'down' | 'flat';

interface StatCardProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: StatusTone;
  trend?: {
    direction: TrendDirection;
    label: string;
  };
  className?: string;
}

const toneStyles: Record<StatusTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-success-subtle text-success-subtle-foreground',
  warning: 'bg-warning-subtle text-warning-subtle-foreground',
  danger: 'bg-destructive-subtle text-destructive-subtle-foreground',
  info: 'bg-info-subtle text-info-subtle-foreground',
};

const trendIcons = {
  up: ArrowUpRight,
  down: ArrowDownRight,
  flat: ArrowRight,
} as const;

const trendStyles = {
  up: 'text-success',
  down: 'text-destructive',
  flat: 'text-muted-foreground',
} as const;

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'neutral',
  trend,
  className,
}: StatCardProps) {
  const TrendIcon = trend ? trendIcons[trend.direction] : null;

  return (
    <div className={cn('rounded-lg border bg-card p-4 shadow-elevation-xs', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-foreground">
            {value}
          </p>
        </div>
        {Icon ? (
          <span
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
              toneStyles[tone],
            )}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
        ) : null}
      </div>
      {hint || (trend && TrendIcon) ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {trend && TrendIcon ? (
            <span
              className={cn(
                'inline-flex items-center gap-0.5 font-medium',
                trendStyles[trend.direction],
              )}
            >
              <TrendIcon className="h-3 w-3" aria-hidden="true" />
              {trend.label}
            </span>
          ) : null}
          {hint ? <span className="text-muted-foreground">{hint}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
