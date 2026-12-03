import { useTranslations } from '@credalent/i18n/react';
import Link from 'next/link';
import { JobsList } from '@/features/jobs-list';
import type { JobRow } from '@/features/jobs-list/domain/jobsList.ts';

// AIV-P2-027: "Active jobs" on the Main artboard (docs/01-design/artboards/Main.dc.html): the Jobs list's own table
// (AIV-P1-006), open jobs only, with each approved job's evidence coverage from insights. Deviations: the Jobs list's
// columns and copy as they are (the hiring owner in its own column, "scoring guide" for rubric, AIV-P1-165), not the
// artboard's owner line under the title; no filter tabs or client filter: "All jobs" opens the Jobs list for those. The
// first five open jobs only (AIV-P2-027 Gherkin), the rest behind "All jobs".

/** The overview is a glance (Gherkin: "5 rows"); "All jobs" opens the rest. The rows arrive oldest job first. */
export const ACTIVE_JOBS_SHOWN = 5;

export function ActiveJobs({ rows: all, canImport }: { rows: JobRow[]; canImport: boolean }) {
  const t = useTranslations('value.jobs');
  const rows = all.slice(0, ACTIVE_JOBS_SHOWN);
  return (
    <section
      aria-labelledby="active-jobs-title"
      className="min-w-0 rounded-card border border-border bg-surface p-5 shadow-1"
    >
      <div className="mb-3.5 flex flex-wrap items-start justify-between gap-3">
        <h2 id="active-jobs-title" className="font-display text-section text-text">
          {t('title')}
        </h2>
        <Link href="/app/jobs" className="font-medium underline-offset-2 hover:underline">
          {t('all')}
        </Link>
      </div>
      <JobsList
        filters={false}
        canImport={canImport}
        view={{
          status: 'ready',
          rows,
          total: rows.length,
          filter: 'all',
          counts: { all: rows.length, needsAction: 0, rubricNotApproved: 0, closed: 0 },
          onFilterChange: () => undefined,
          clients: null,
          client: '',
          onClientChange: () => undefined,
        }}
      />
    </section>
  );
}
