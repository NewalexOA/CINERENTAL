export interface ProjectPeriodFields {
  start_date?: string | null;
  end_date?: string | null;
  summary_start_date?: string | null;
  summary_end_date?: string | null;
}

/**
 * Display period of a project: the computed summary booking period when it
 * exists, otherwise the planned project dates. Both may be null.
 */
export function resolveProjectPeriod(project: ProjectPeriodFields): {
  start: string | null;
  end: string | null;
} {
  if (project.summary_start_date && project.summary_end_date) {
    return {
      start: project.summary_start_date,
      end: project.summary_end_date,
    };
  }
  if (project.start_date && project.end_date) {
    return {
      start: project.start_date,
      end: project.end_date,
    };
  }
  return { start: null, end: null };
}
