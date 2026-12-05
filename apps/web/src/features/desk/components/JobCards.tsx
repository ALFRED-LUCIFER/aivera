'use client';
// AIV-P1-266: "Your jobs", from board S.1 (docs/01-design/artboards/SimpleDesk.dc.html): one card per open job the
// member may see, with its best match, client and CVs, its suggestions as a bar and one next action. Deviations:
// - the fourth bucket is "Needs more evidence", not "Unlikely fit": thin evidence is a gap to close, never a reason to
//   reject (AGENTS.md 1.6), as Simple mode's Results names it (AIV-P1-263);
// - the bar's colours are the status tokens, and the bar is an image named with every bucket's count in words, beside
//   a legend of words: colour never carries a bucket alone (DESIGN.md);
// - the ring is the shared MatchRing (104 px, unit "best"), not a 76 px copy; with nobody assessed it reads "No one
//   assessed yet" instead of a figure (AGENTS.md 1.7);
// - "Send shortlist" and "Decide Round 2" open the job's pack (the send-shortlist page is AIV-P1-268), "Review top 3"
//   and "Ask N for proof" its ranking, "Add CVs" its Add CVs page; a hiring owner, who neither sends nor invites,
//   gets "Decide Round 2" or "Open candidates" (its ranking); each action is a secondary button (one primary per
//   view) and its accessible name adds the job;
// - the cards wrap to one column on narrow screens instead of a fixed two-column grid.

import { useTranslations } from '@credalent/i18n/react';
import { MatchRing, buttonClassName } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { SUGGESTIONS, type Suggestion } from '@/features/ranking/domain/simple.ts';
import type { JobCard, NextStep } from '../domain/desk.ts';

const BAR: Record<Suggestion, string> = {
  interview: 'bg-ok-text',
  verifyFirst: 'bg-info-text',
  maybe: 'bg-text-3',
  moreEvidence: 'bg-border-strong',
};

const hrefOf = (jobId: string, next: NextStep) =>
  next.kind === 'sendShortlist' || next.kind === 'decideRound2'
    ? packHref(jobId, next.packId)
    : next.kind === 'addCvs'
      ? `/app/jobs/${jobId}/import`
      : `/app/jobs/${jobId}/candidates`;

function Legend() {
  const t = useTranslations('ranking.suggestion');
  const label = useTranslations('desk.simple')('legend');
  return (
    <ul aria-label={label} className="flex flex-wrap gap-x-4 gap-y-1.5 text-meta text-text-2">
      {SUGGESTIONS.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className={`size-2.5 rounded-xs ${BAR[s]}`} />
          {t(s)}
        </li>
      ))}
    </ul>
  );
}

function Card({ job }: { job: JobCard }) {
  const t = useTranslations('desk.simple');
  const percentSign = useTranslations('ranking.simple')('percentSign');
  const total = SUGGESTIONS.reduce((sum, s) => sum + job.counts[s], 0);
  const action = 'count' in job.next ? t(job.next.kind, { count: job.next.count }) : t(job.next.kind);
  return (
    <li className="flex flex-col gap-3.5 rounded-card border border-border bg-surface p-5 shadow-1">
      <div className="flex items-center gap-4">
        {job.best === null ? (
          <span className="text-meta text-text-2">{t('noBest')}</span>
        ) : (
          <MatchRing
            value={job.best}
            label={t('bestLabel', { value: job.best })}
            unit={t('best')}
            percentSign={percentSign}
            unavailableLabel={t('noBest')}
          />
        )}
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-card font-bold">{job.title}</h3>
          <span className="text-meta text-text-2">
            {job.client ? t('clientCvs', { client: job.client, count: job.cvs }) : t('cvs', { count: job.cvs })}
          </span>
        </div>
      </div>
      {total > 0 && (
        <div
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a drawn bar, named with every count in words
          role="img"
          aria-label={t('bar', { total, ...job.counts })}
          className="flex h-2.5 gap-0.5 overflow-hidden rounded-full"
        >
          {SUGGESTIONS.map(
            (s) => job.counts[s] > 0 && <span key={s} className={BAR[s]} style={{ flex: `${job.counts[s]} 1 0` }} />,
          )}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <span className="text-meta text-text-2">
          {t('toInterview', { interview: job.counts.interview, verify: job.counts.verifyFirst })}
        </span>
        {/* The hrefs are built from opaque ids, which typed routes cannot check. */}
        <Link
          href={hrefOf(job.jobId, job.next) as Route}
          aria-label={t('nextLabel', { action, job: job.title })}
          className={buttonClassName('secondary')}
        >
          {action}
        </Link>
      </div>
    </li>
  );
}

/** "Your jobs": one card per open job, in the jobs' order; "No open jobs yet." with none. */
export function JobCards({ jobs }: { jobs: JobCard[] }) {
  const t = useTranslations('desk.simple');
  return (
    <section aria-labelledby="your-jobs" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="your-jobs" className="font-display text-section">
          {t('jobs')}
        </h2>
        {jobs.length > 0 && <Legend />}
      </div>
      {jobs.length === 0 ? (
        <p className="text-text-2">{t('noJobs')}</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4">
          {jobs.map((job) => (
            <Card key={job.jobId} job={job} />
          ))}
        </ul>
      )}
    </section>
  );
}
