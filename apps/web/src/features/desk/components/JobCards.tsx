'use client';
// Deviations from the Desk artboard's "Jobs by pace", each with its reason:
// - "Blocked: scoring guide not approved" and the stage "Writing the scoring guide", not "rubric": the plain-words
//   copy (AIV-P1-165 §15), as the Jobs list says it.
// - Every job's name links to its page, not only the first row's.
// - A job with no deadline after its scoring guide reads "No deadline set" under Next deadline and Pace, and is not
//   judged (AIV-P2-018 "A job with no deadline is not judged").

import { useTranslations } from '@credalent/i18n/react';
import { Card, DataTable, StatusBadge, type DataTableColumn, type StatusBadgeStatus } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { PaceRow } from '../domain/desk.ts';

const CHIP: Record<PaceRow['pace']['pace'], StatusBadgeStatus> = {
  on_track: 'supported',
  at_risk: 'needsValidation',
  blocked: 'contradiction',
  no_deadline: 'informational',
};

type Row = PaceRow & { link: ReactNode; stageText: string; deadlineText: string; chip: ReactNode };

const cells: (Omit<DataTableColumn<Row>, 'header'> & {
  id: 'job' | 'daysOpen' | 'stage' | 'daysInStage' | 'deadline' | 'pace';
})[] = [
  { id: 'job', cell: (row) => row.link },
  { id: 'daysOpen', numeric: true, cell: (row) => row.daysOpen },
  { id: 'stage', cell: (row) => row.stageText },
  { id: 'daysInStage', numeric: true, cell: (row) => row.daysInStage },
  { id: 'deadline', cell: (row) => row.deadlineText },
  { id: 'pace', cell: (row) => row.chip },
];

/**
 * My desk's "Jobs by pace" (AIV-P2-018): each open job's days open, stage, days in stage, next deadline and pace, the
 * insights rule's verdict as a status chip with its icon and word, and every "At risk" or "Blocked" with its reason.
 */
export function JobsByPace({ rows }: { rows: PaceRow[] }) {
  const t = useTranslations('desk.pace');
  const tStage = useTranslations('jobsList.stage');
  const deadline = (row: PaceRow) =>
    row.deadline
      ? t('due', {
          kind: row.deadline.kind,
          when: row.dueIn === 0 ? 'today' : (row.dueIn ?? 0) < 0 ? 'past' : 'later',
          // Noon UTC is the same calendar day in every Gulf time zone.
          on: new Date(`${row.deadline.on}T12:00:00Z`),
        })
      : t(row.stage === 'defining_rubric' ? 'notStarted' : 'noDeadline');
  const verdict = ({ pace }: PaceRow) =>
    pace.pace === 'at_risk' && pace.reason === 'requests_open'
      ? t('requests_open', { count: pace.count })
      : t(
          pace.pace === 'at_risk' || pace.pace === 'blocked'
            ? pace.reason
            : pace.pace === 'on_track'
              ? 'on_track'
              : 'noDeadline',
        );
  const shown: Row[] = rows.map((row) => ({
    ...row,
    link: (
      // The href is built from an opaque id, which typed routes cannot check.
      <Link href={`/app/jobs/${row.jobId}` as Route} className="font-semibold text-text hover:underline">
        {row.job}
      </Link>
    ),
    stageText: tStage(row.stage),
    deadlineText: deadline(row),
    chip: <StatusBadge status={CHIP[row.pace.pace]} label={verdict(row)} />,
  }));
  return (
    <Card title={t('title')} level={2}>
      <p className="mb-3 text-meta text-text-2">{t('intro')}</p>
      <DataTable
        caption={t('title')}
        getRowId={(row) => row.jobId}
        rows={shown}
        emptyMessage={t('empty')}
        columns={cells.map((column) => ({ ...column, header: t(column.id) }))}
      />
    </Card>
  );
}
