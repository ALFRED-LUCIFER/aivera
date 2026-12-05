import { useTranslations } from '@credalent/i18n/react';
import { Button, StatusBadge, UploadIcon, type ButtonProps } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { rubricLabel } from '@/features/jobs-list/domain/jobsList.ts';
import { PageHeader } from '@/features/shell';
import { jobPageHref, type JobHeaderView, type JobPage } from '../domain/jobHeader.ts';

const check = (
  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="m3.5 8.5 3 3 6-7" />
  </svg>
);

// "Add CVs" in the header's actions (AIV-P1-101, AIV-P1-165): the Rubric artboard's "Import candidates" and the
// Candidates artboard's "Add candidates", one name for the action. It opens the Add CVs dialog over the job page.
const ADD_CVS_PAGES: readonly JobPage[] = ['rubric', 'candidates'];

/**
 * The header's "Add CVs" button, the Add CVs dialog's trigger (it passes the dialog's props and ref through). Primary
 * when adding CVs is the job's one next step (`addCvsIsNext`, AIV-P1-165), secondary otherwise.
 */
export function AddCvsButton({ primary, ...props }: ButtonProps & { primary: boolean }) {
  const t = useTranslations('jobHeader');
  return (
    <Button {...props} variant={primary ? 'primary' : 'secondary'}>
      <UploadIcon />
      {t('addCvs')}
    </Button>
  );
}

/** Every job page's header (AIV-P1-011): breadcrumb, title, where the job stands, and its stages as links. */
export function JobHeader({
  view,
  current,
  ownerAction,
  addCvs,
  jobActions,
}: {
  view: JobHeaderView;
  current: JobPage | null;
  /** The admin's "Change hiring owner" control, shown beside the meta line (AIV-P1-097). */
  ownerAction?: ReactNode;
  /** The Add CVs dialog and its button, for admins and recruiters only; the add-applicants action checks it again. */
  addCvs?: ReactNode;
  /**
   * The job's own actions ("Close job", AIV-P1-206), secondary buttons beside "Add CVs", for admins and recruiters only;
   * the actions check it again. Deviation: the artboards draw no job menu, and @credalent/ui has none, so they are
   * plain buttons.
   */
  jobActions?: ReactNode;
}) {
  const t = useTranslations();
  const meta = [
    view.team,
    view.location,
    view.hiringOwner ? t('jobHeader.hiringOwner', { name: view.hiringOwner }) : t('jobHeader.noHiringOwner'),
    // An agency job ends on its client (Import, Evidence and Calibrate artboards), in-house on the assessed count
    // (Rubric artboard); the artboards disagree, so open question 5 of AIV-P1-100 stands.
    view.client ? t('jobHeader.client', { name: view.client }) : t('jobHeader.assessed', { count: view.assessed }),
  ].filter(Boolean);
  return (
    <div className="mb-6">
      <PageHeader
        breadcrumb={
          <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2">
            <Link href="/app/jobs" className="underline underline-offset-2 hover:text-text">
              {t('shell.nav.jobs')}
            </Link>
            <span aria-hidden="true">{'/'}</span>
            <span aria-current="page">{view.title}</span>
          </nav>
        }
        title={view.title}
        description={
          <div className="flex flex-col gap-1.5">
            <p>{meta.join(' · ')}</p>
            {ownerAction}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {view.closed && <StatusBadge status="informational" label={t('jobHeader.closed')} />}
            <StatusBadge
              status={view.rubric.approved ? 'supported' : 'needsValidation'}
              label={t(`jobsList.rubric.${rubricLabel(view.rubric)}`)}
            />
            {current && ADD_CVS_PAGES.includes(current) && addCvs}
            {jobActions}
          </div>
        }
      />
      <nav aria-label={t('jobHeader.stagesLabel')}>
        {/* Deviation (AIV-P1-255, owner's word, 4 Dec 2026): the artboards (Rubric, Import, Evidence, Candidates,
            Calibrate) draw each step as a card with a label and a status line ("Approved, version 2", "212 imported",
            "Top 10 ready"). Each step is one line instead: its state icon, a short label and its count. The scoring
            guide's version line is gone (the header's chip says its state); "Not started", "Starts after scoring guide
            approval" and "Done" are read to a screen reader, not drawn; "Top 10 ready" and "Shortlist ready" are a
            tick. Steps are as wide as their text and wrap whole, where the artboard's cards share the row equally. */}
        {/* Meta size and tight gaps: the seven fit one row at 1280 px with all three counts shown. */}
        {/* Where the job stands (AIV-P1-279): its current step draws an ink dot, a blocked one a bar, each with its
            word for a screen reader. */}
        <ol className="flex flex-wrap gap-1.5">
          {view.stages.map(({ page, count, state, waits, round }, index) => {
            const isCurrent = page === current;
            const done = state === 'done';
            return (
              <li key={page}>
                <Link
                  href={jobPageHref(view.jobId, page) as Route}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`flex h-10 items-center gap-1.5 rounded-control border px-2 text-meta whitespace-nowrap text-text transition-colors duration-120 ease-case motion-reduce:transition-none hover:border-text-3 ${isCurrent ? 'border-text bg-surface font-semibold' : 'border-border font-medium'}`}
                >
                  {/* The current stage carries its number, a done one its tick (Candidates artboard). */}
                  <span
                    aria-hidden="true"
                    data-state={state}
                    className={`grid size-5 flex-none place-items-center rounded-full ${done || isCurrent ? 'bg-action text-on-action' : 'border-[1.5px] border-border-strong'}`}
                  >
                    {isCurrent ? (
                      <span className="text-meta font-semibold tabular-nums">{index + 1}</span>
                    ) : done ? (
                      check
                    ) : state === 'current' ? (
                      <span className="size-2 rounded-full bg-text" />
                    ) : (
                      state === 'blocked' && <span className="h-0.5 w-2.5 rounded-full bg-text-2" />
                    )}
                  </span>
                  {round
                    ? t('jobHeader.compact.round', {
                        round: round.name ?? t('interviews.roundNumber', { n: round.n }),
                        count,
                      })
                    : t(`jobHeader.compact.${page}`, { count })}
                  {/* The state in words after the visible label (WCAG 2.5.3): never the icon or colour alone. */}
                  <span className="sr-only">
                    {' '}
                    {t(
                      done
                        ? 'jobHeader.done'
                        : state === 'current'
                          ? 'jobHeader.status.current'
                          : state === 'blocked'
                            ? 'jobHeader.status.blocked'
                            : waits
                              ? 'jobHeader.status.afterApproval'
                              : 'jobHeader.status.notStarted',
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}
