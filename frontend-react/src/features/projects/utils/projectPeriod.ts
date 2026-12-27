export interface ProjectPeriodFields {
  start_date?: string | null;
  end_date?: string | null;
}

/**
 * Display period of a project: its planned dates when both are set, otherwise
 * nulls.
 */
export function resolveProjectPeriod(project: ProjectPeriodFields): {
  start: string | null;
  end: string | null;
} {
  if (project.start_date && project.end_date) {
    return {
      start: project.start_date,
      end: project.end_date,
    };
  }
  return { start: null, end: null };
}
