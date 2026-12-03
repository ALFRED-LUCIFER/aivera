'use client';

import type { Messages } from '@credalent/i18n';
import { useTranslations } from '@credalent/i18n/react';
import { DataTable, ValueBasis, type DataTableColumn } from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { basisKind, figure, type MetricReading, type NextStep } from '../domain/value.ts';

// AIV-P2-026: "Supporting metrics" on the Main artboard (docs/01-design/artboards/Main.dc.html), in the shared
// DataTable. Deviations:
// - a metric with no observed figure shows "Not yet available" alone in the Value column, and its projection ("7 h")
//   beside the Projection marker in the Basis column, never under the value (the scenario: a projection is never in
//   the value column);
// - a metric with nothing to act on reads "Nothing to do now" as its next step; "Review the 2 declined" stays plain
//   text, as the artboard draws it: there is no declined-shortlists page yet;
// - the table has a caption for screen readers (the shared DataTable's), and the shared error state.

type Key = keyof Messages['value']['supporting']['metrics'];
export type SupportingRow = { reading: MetricReading; next: NextStep };

export type SupportingView =
  { status: 'loading' } | { status: 'ready'; rows: SupportingRow[] } | { status: 'error'; onRetry: () => void };

const definitions: readonly string[] = ['shortlist_acceptance_rate', 'evidence_coverage', 'time_to_decision'];
const illustrative: readonly string[] = ['candidates_interviewed_per_completed_hire', 'hiring_manager_hours_per_hire'];

function MetricCell({ row: { reading } }: { row: SupportingRow }) {
  const t = useTranslations('value.supporting');
  const key = reading.key as Key;
  return (
    <span className="flex flex-col font-medium whitespace-normal text-text">
      {t(`metrics.${key}`)}
      {definitions.includes(key) && (
        <span className="text-meta font-normal text-text-2">
          {t(`definitions.${key as 'shortlist_acceptance_rate'}`)}
        </span>
      )}
    </span>
  );
}

function ValueCell({ row: { reading } }: { row: SupportingRow }) {
  const t = useTranslations('value.supporting');
  const tBasis = useTranslations('insights.basis');
  const { actual } = reading;
  const text = figure(reading.key, actual);
  if (text === null) return <span className="font-semibold text-text-2">{tBasis('not_yet_available')}</span>;
  const sample = actual.basis !== 'not_yet_available' ? actual.sample : undefined;
  return (
    <span className="flex flex-col whitespace-nowrap">
      <span className="text-[20px] leading-[26px] font-semibold tabular-nums">{text}</span>
      {sample && definitions.includes(reading.key) && (
        <span className="text-meta text-text-2 tabular-nums">
          {t(`sample.${reading.key as 'shortlist_acceptance_rate'}`, sample)}
        </span>
      )}
    </span>
  );
}

function BasisCell({ row: { reading } }: { row: SupportingRow }) {
  const t = useTranslations('value.supporting');
  const tBasis = useTranslations('insights.basis');
  const tNote = useTranslations('insights.note');
  const { actual, projection, baseline } = reading;
  // With no observed figure, the projection is the basis there is; with neither, "Not yet available".
  const shown = actual.basis === 'not_yet_available' && projection.basis === 'projection' ? projection : actual;
  const projected = shown === projection ? figure(reading.key, projection) : null;
  const note = actual.basis !== 'not_yet_available' && actual.note === 'small_sample' ? tNote('small_sample') : null;
  const baselineLine = illustrative.includes(reading.key)
    ? t('baseline', {
        value:
          baseline.basis === 'baseline' && baseline.note === 'illustrative_baseline'
            ? t(`illustrativeBaseline.${reading.key as 'hiring_manager_hours_per_hire'}`)
            : (figure(reading.key, baseline) ?? tBasis('not_yet_available')),
      })
    : reading.key === 'time_to_decision' && baseline.basis === 'not_yet_available'
      ? t('noBaseline')
      : null;
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="flex items-center gap-2">
        <ValueBasis basis={basisKind(shown)} label={tBasis(shown.basis)} />
        {projected && <span className="font-semibold tabular-nums">{projected}</span>}
      </span>
      {note && <span className="text-meta text-text-2">{note}</span>}
      {baselineLine && <span className="text-meta text-text-2">{baselineLine}</span>}
    </span>
  );
}

function NextCell({ row: { next } }: { row: SupportingRow }) {
  const t = useTranslations('value.supporting.next');
  const text = t(next.key as 'none', { count: next.count ?? 0 });
  if (!next.href) return <span className="text-text-2">{text}</span>;
  return next.href.startsWith('#') ? (
    <a href={next.href} className="font-medium underline-offset-2 hover:underline">
      {text}
    </a>
  ) : (
    // The pack's path is built from opaque ids, which typed routes cannot check.
    <Link href={next.href as Route} className="font-medium underline-offset-2 hover:underline">
      {text}
    </Link>
  );
}

const cells: (Omit<DataTableColumn<SupportingRow>, 'header'> & {
  id: keyof Messages['value']['supporting']['columns'];
})[] = [
  { id: 'metric', cell: (row) => <MetricCell row={row} /> },
  { id: 'value', cell: (row) => <ValueCell row={row} /> },
  { id: 'basis', cell: (row) => <BasisCell row={row} /> },
  { id: 'next', cell: (row) => <NextCell row={row} /> },
];

export function SupportingMetrics({ view }: { view: SupportingView }) {
  const t = useTranslations('value.supporting');
  return (
    <section
      aria-labelledby="supporting-title"
      className="min-w-0 flex-[8_1_520px] rounded-card border border-border bg-surface shadow-1"
    >
      <div className="flex flex-col gap-0.5 px-5 pt-5 pb-3.5">
        <h2 id="supporting-title" className="font-display text-section text-text">
          {t('title')}
        </h2>
        <p className="text-meta text-text-2">{t('lead')}</p>
      </div>
      <DataTable
        caption={t('caption')}
        columns={cells.map((c) => ({ ...c, header: t(`columns.${c.id}`) }))}
        rows={view.status === 'ready' ? view.rows : []}
        getRowId={(row) => row.reading.key}
        emptyMessage={t('empty')}
        loading={view.status === 'loading'}
        loadingLabel={t('loading')}
        {...(view.status === 'error' && {
          error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
        })}
      />
    </section>
  );
}
