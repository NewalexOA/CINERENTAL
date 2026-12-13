import { useCallback, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import { ArrowLeft } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { DATE_FORMAT } from '../../../lib/date-formats';
import { projectsService } from '../../../services/projects';
import { ProjectStatus } from '../../../types/project';
import { EquipmentAcceptancePanel } from '../components/EquipmentAcceptancePanel';
import { ProjectStatusBadge } from '../components/ProjectStatusBadge';
import {
  progressCaption,
  progressSegments,
  sessionMarkKind,
} from '../utils/acceptanceProgress';
import { moscowCalendarDay } from '../utils/positionStatus';

interface SessionProgress {
  accepted: number;
  reverted: number;
}

const NO_PROGRESS: SessionProgress = { accepted: 0, reverted: 0 };

/**
 * Story 4–6 — acceptance of a project's equipment as a full page.
 *
 * The page loads the project, labels every value of the header («Проект:»,
 * «Клиент:», «Окончание проекта:») and shows the session progress; the panel
 * owns the session (date, marks, draft) and reports its counters upward.
 */
export default function ProjectAcceptancePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const projectId = Number(id);
  const [progress, setProgress] = useState<SessionProgress>(NO_PROGRESS);

  const goBack = useCallback(() => {
    navigate(`/projects/${projectId}`);
  }, [navigate, projectId]);

  // A stable callback keeps the panel's report effect from re-running on every
  // page render; an identical counter pair keeps the previous object.
  const handleProgressChange = useCallback((next: SessionProgress) => {
    setProgress((current) =>
      current.accepted === next.accepted && current.reverted === next.reverted
        ? current
        : next,
    );
  }, []);

  const { data: project, isLoading, error } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsService.getById(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
  });

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Загрузка проекта...</div>;
  }
  if (error || !project) {
    return <div className="p-8 text-center text-destructive">Ошибка загрузки проекта</div>;
  }

  const clientName = project.client_name ?? project.client?.name;
  const endDay = moscowCalendarDay(project.end_date);
  const total = project.bookings?.length ?? 0;
  const marked = progress.accepted + progress.reverted;
  const isRevertSession = project.status === ProjectStatus.COMPLETED;
  // The header must name what is actually marked, not what the project status
  // implies: a revert mark is possible on an ACTIVE project.
  const caption = progressCaption(
    sessionMarkKind(progress.accepted, progress.reverted),
    isRevertSession,
  );
  const segments = progressSegments(progress.accepted, progress.reverted, total);
  // The progress block promises a session; a project that cannot be accepted
  // has none, and the panel below says so explicitly.
  const canApply =
    project.status === ProjectStatus.ACTIVE || project.status === ProjectStatus.COMPLETED;

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex shrink-0 flex-col gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-6 w-fit text-xs text-muted-foreground"
          onClick={goBack}
        >
          <ArrowLeft className="mr-1 h-3 w-3" /> Назад к проекту
        </Button>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight">Приёмка оборудования</h1>
            <div
              className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
              data-testid="acceptance-page-meta"
            >
              <span className="text-muted-foreground">Проект:</span>
              <span className="font-semibold text-foreground">{project.name}</span>
              <ProjectStatusBadge status={project.status} className="text-xs" />
              {clientName && (
                <>
                  <span aria-hidden="true" className="text-border">
                    ·
                  </span>
                  <span className="text-muted-foreground">Клиент:</span>
                  <span>{clientName}</span>
                </>
              )}
              <span aria-hidden="true" className="text-border">
                ·
              </span>
              <span className="text-muted-foreground">Окончание проекта:</span>
              <span>{endDay ? format(endDay, DATE_FORMAT) : '—'}</span>
            </div>
          </div>

          {canApply && (
            <div
              className="w-full rounded-[10px] border bg-card px-3 py-2.5 sm:w-[196px] sm:shrink-0"
              data-testid="acceptance-page-progress"
            >
              <div className="flex items-baseline gap-1">
                <span className="text-xl font-bold leading-none">{marked}</span>
                <span className="text-xs text-muted-foreground">/ {total}</span>
              </div>
              <div className="mb-2 mt-1 text-[0.6875rem] text-muted-foreground">{caption}</div>
              <div className="flex h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-success" style={{ width: `${segments.accept}%` }} />
                <div className="h-full bg-info" style={{ width: `${segments.revert}%` }} />
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <EquipmentAcceptancePanel
          project={project}
          onDone={goBack}
          onCancel={goBack}
          onProgressChange={handleProgressChange}
        />
      </div>
    </div>
  );
}
