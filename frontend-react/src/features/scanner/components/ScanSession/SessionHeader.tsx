/**
 * Session Header Component
 * Displays session metadata, sync status, and management actions
 */

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  FolderOpen,
  FolderPlus,
  Settings,
  Edit2,
  RefreshCw,
} from 'lucide-react';
import { SyncStatus } from '../../types/scanner.types';
import { cn } from '@/lib/utils';

export interface SessionHeaderProps {
  sessionName: string;
  itemCount: number;
  syncStatus: SyncStatus;
  onNewSession: () => void;
  onLoadSession: () => void;
  onManageSessions: () => void;
  onRenameSession: () => void;
  onSync: () => void;
  isSyncing?: boolean;
}

/**
 * Get sync status indicator configuration
 */
const getSyncStatusConfig = (status: SyncStatus) => {
  switch (status) {
    case 'synced':
      return { color: 'bg-success', label: 'Синхронизировано' };
    case 'dirty':
      return { color: 'bg-warning', label: 'Несохранённые изменения' };
    case 'error':
      return { color: 'bg-destructive', label: 'Ошибка синхронизации' };
    case 'local_only':
      return { color: 'bg-muted-foreground/60', label: 'Только локально' };
  }
};

export function SessionHeader({
  sessionName,
  itemCount,
  syncStatus,
  onNewSession,
  onLoadSession,
  onManageSessions,
  onRenameSession,
  onSync,
  isSyncing = false,
}: SessionHeaderProps) {
  const statusConfig = getSyncStatusConfig(syncStatus);

  return (
    <div className="flex items-center gap-3 border-b bg-card px-4 py-3">
      {/* Edit button + Session name */}
      <Button
        variant="ghost"
        size="icon"
        onClick={onRenameSession}
        className="h-7 w-7 shrink-0"
        title="Переименовать сессию"
      >
        <Edit2 className="h-3.5 w-3.5" />
      </Button>
      <h2 className="text-sm font-semibold truncate flex-1 min-w-0" title={sessionName}>
        {sessionName}
      </h2>

      {/* Count and status - grouped with action buttons */}
      <Badge variant="secondary" className="shrink-0 whitespace-nowrap">{itemCount} шт.</Badge>
      <div
        className={cn('h-2.5 w-2.5 shrink-0 rounded-full', statusConfig.color)}
        title={statusConfig.label}
      />

      {/* Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        <Button
          variant="outline"
          size="icon"
          onClick={onNewSession}
          className="h-8 w-8"
          title="Новая сессия"
        >
          <FolderPlus className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          onClick={onLoadSession}
          className="h-8 w-8"
          title="Загрузить сессию"
        >
          <FolderOpen className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          onClick={onManageSessions}
          className="h-8 w-8"
          title="Управление сессиями"
        >
          <Settings className="h-4 w-4" />
        </Button>
        <Button
          variant="default"
          size="sm"
          onClick={onSync}
          disabled={isSyncing || syncStatus === 'synced'}
          className="gap-1.5"
        >
          <RefreshCw
            className={cn('h-4 w-4', isSyncing && 'animate-spin')}
          />
          {isSyncing ? 'Синхр...' : 'Синхр.'}
        </Button>
      </div>
    </div>
  );
}
