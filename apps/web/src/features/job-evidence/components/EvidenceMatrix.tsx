'use client';
// The Evidence stage (AIV-P1-105), ported from docs/01-design/artboards/Evidence.dc.html. Deviations:
// - No "Request evidence from N" in the header, nor its preview: bulk requests from this page are AIV-P1-107, the
//   header button AIV-P1-111 (#511).
// - No "Authorship checks" card: AIV-P1-106.
// - Columns carry the rubric's competency names ("LLM systems in production"), not the artboard's short names: the
//   rubric has no short name. "needs N" sits on the same line: DataTable headers are text.
// - The shared StrengthMeter puts its segments beside the word, not above it.
// - A competency with nothing cited reads "No evidence", a gap like Claim: calling it a claim would invent one.
// - "Ready for the next step" says "Top 10 are assessed", not "assessed and checked" (authorship checks are AIV-P1-106),
//   and shows only once ten candidates are ranked.
// - The request column is left out for hiring owners: evidence requests are admins' and recruiters'.
// - Waiting for approval reads "Starts after scoring guide approval" (the code's one name, DESIGN.md), not "rubric".
// - A request line has no "· reminded <date>": no reminder is recorded until the follow-up worker (AIV-P1-040).
// - The first 7 rows show, then "Show all N", as on the ranking: lower-ranked candidates stay reachable (AGENTS.md 1.5).
// - Competency columns are start-aligned, as DataTable aligns every column, not centred.

import { useTranslations } from '@credalent/i18n/react';
import { Button, DataTable, StrengthMeter, buttonClassName, type DataTableColumn } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { competencyAnchor, profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import type { EvidenceColumn, EvidenceMatrixView, EvidenceRow, RequestLine } from '../domain/jobEvidence.ts';

type EvidenceMatrixProps = {
  view: { status: 'loading' } | { status: 'error'; onRetry: () => void } | EvidenceMatrixView;
};

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const nameCell = (row: EvidenceRow) => <NameCell row={row} />;
const strengthCell = (jobId: string, column: EvidenceColumn) => (row: EvidenceRow) => (
  <StrengthCell row={row} jobId={jobId} column={column} />
);
const requestCell = (row: EvidenceRow) =>
  row.request ? (
    <span className="text-text-2">
      <RequestText request={row.request} />
    </span>
  ) : null;

export function EvidenceMatrix({ view }: EvidenceMatrixProps) {
  const t = useTranslations('jobEvidence');
  const ready = view.status === 'ready' ? view : null;
  const columns: DataTableColumn<EvidenceRow>[] = [
    { id: 'candidate', header: t('candidate'), cell: nameCell },
    ...(ready?.columns ?? []).map((column) => ({
      id: column.competencyId,
      header: t('column', { name: column.name, needed: column.needed }),
      cell: strengthCell(ready?.jobId ?? '', column),
    })),
    ...(ready?.requests ? [{ id: 'request', header: t('request'), cell: requestCell }] : []),
  ];

  return (
    <section aria-labelledby="evidence-by-competency" className="flex flex-col gap-4 self-stretch">
      <div className="flex flex-col gap-1">
        <h2 id="evidence-by-competency" className="font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="max-w-[80ch] text-body text-text-2">{t('intro')}</p>
      </div>
      <DataTable
        caption={t('caption')}
        columns={columns}
        rows={ready?.rows ?? []}
        getRowId={(row) => row.personId}
        emptyMessage={t('empty')}
        loading={view.status === 'loading'}
        loadingLabel={t('loading')}
        {...(ready &&
          ready.total > 0 && {
            footer: (
              <>
                <span>
                  {t('showing', {
                    shown: ready.rows.length,
                    total: ready.total,
                    thinnest: ready.thinnest ? 'yes' : 'no',
                    name: ready.thinnest?.column.name ?? '',
                    backed: ready.thinnest?.backed ?? 0,
                    top: ready.thinnest?.top ?? 0,
                  })}
                </span>
                {ready.rows.length < ready.total && (
                  <Button size="compact" onClick={ready.onShowAll}>
                    {t('showAll', { count: ready.total })}
                  </Button>
                )}
              </>
            ),
          })}
        {...(view.status === 'error' && {
          error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
        })}
      />
      {ready?.topReady && (
        <section
          aria-labelledby="evidence-next-step"
          className="flex max-w-[60ch] flex-col gap-2.5 rounded-card border border-border bg-surface p-5 shadow-1"
        >
          <h2 id="evidence-next-step" className="font-display text-card text-text">
            {t('next.title')}
          </h2>
          <p className="text-body text-text-2">{t('next.body')}</p>
          <div>
            {/* jobPageHref builds the path from the job id, which typed routes cannot check. */}
            <Link href={jobPageHref(ready.jobId, 'candidates') as Route} className={buttonClassName('primary')}>
              {t('next.ranking')}
            </Link>
          </div>
        </section>
      )}
    </section>
  );
}

function NameCell({ row }: { row: EvidenceRow }) {
  const t = useTranslations('jobEvidence');
  return <span className="font-semibold">{row.name ?? t('unnamed')}</span>;
}

/** The strength word, linked to that competency's evidence on the candidate's profile for this job (AIV-P1-045). */
function StrengthCell({ row, jobId, column }: { row: EvidenceRow; jobId: string; column: EvidenceColumn }) {
  const t = useTranslations('jobEvidence');
  const strength = row.cells[column.competencyId] ?? null;
  const word = t(`strength.${strength ?? 'none'}`);
  return (
    // profileHref builds the path from opaque ids, which typed routes cannot check.
    <Link
      href={`${profileHref(row.personId, jobId)}#${competencyAnchor(column.competencyId)}` as Route}
      aria-label={t('cell', { name: row.name ?? t('unnamed'), competency: column.name, strength: word })}
      className="inline-flex min-h-10 items-center rounded-control px-1 hover:bg-surface-subtle"
    >
      {/* A claim and nothing cited are both a gap: no segment filled, neutral ink (AGENTS.md 1.6). */}
      <StrengthMeter strength={strength ?? 'claim'} label={word} />
    </Link>
  );
}

/** "Sent 18 Nov · no reply", the date in the viewer's workspace time zone. */
function RequestText({ request }: { request: RequestLine }) {
  const t = useTranslations('jobEvidence.requestStatus');
  if (request.status === 'none' || request.status === 'draft') return t(request.status);
  return request.sentAt ? t(request.status, { sentAt: new Date(request.sentAt) }) : t('sentUndated');
}

/** Waiting for the scoring guide: no matrix (nothing is assessed before approval). */
export function EvidenceAwaitingRubric() {
  const t = useTranslations('jobEvidence');
  return (
    <section aria-labelledby="evidence-by-competency" className="flex flex-col gap-1">
      <h2 id="evidence-by-competency" className="font-display text-section text-text">
        {t('title')}
      </h2>
      <p className="text-body text-text-2">{t('awaitingRubric')}</p>
    </section>
  );
}
