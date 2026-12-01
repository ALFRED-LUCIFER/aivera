'use client';

import type { Messages } from '@credalent/i18n';
import { useTranslations } from '@credalent/i18n/react';
import { DataTable, StatTile, ValueBasis, type DataTableColumn } from '@credalent/ui';
import type { QualityView, Rate, VersionRow, WorkspaceRow } from '../domain/quality.ts';

// AIV-P1-127: "Scoring quality" at /ops/quality, from the AQuality artboard (docs/01-design/artboards/AQuality.dc.html):
// the page frame (the console shell, title and lead), the stat tiles and the "By workspace" table only.
// Deviations, each for the ticket or a later one:
// - three tiles on AI quality signals ("Helpful", "Corrected", "Interviews confirming prior evidence"), not the
//   artboard's calibration agreement, overrides, authorship disputes and scoring model: those are AIV-P5-024 (#528);
// - a "By prompt version" table, which the artboard does not draw (the ticket): rates per prompt version and deployment,
//   with the reason codes behind "Corrected";
// - "By workspace" shows signals, helpful, corrected and interviews confirming, not agreement, overrides, disputes,
//   "Since last month", status and "Offer a rubric review": the alert lines and the review offer are AIV-P5-024;
// - no agreement chart, alert lines, "Where recruiters disagree most", fairness checks, model change log or assistant
//   panel: AIV-P5-024 (#528) and AIV-P2-070 (#512); a cell under 5 signals reads "Too few to show" (the ticket);
// - the lead and the "By workspace" intro are new copy: the artboard's speak of fairness and override rates, which this
//   page does not show yet (AIV-P5-024);
// - an "AI quality signals" heading above the tiles, which the artboard does not draw: the page has three sections and
//   each is a labelled region (the console home names its tiles the same way).

export function QualityReport({ view }: { view: QualityView }) {
  const t = useTranslations('ops.quality');
  const tile = (label: string, detail: string, rate: Rate) => (
    <StatTile
      label={label}
      // "Too few to show" is a figure withheld, not a missing one: it reads in words, and "Not yet available" stays for none.
      value={rate.kind === 'percent' ? t('percent', { value: rate.value }) : rate.kind === 'few' ? t('tooFew') : null}
      basis="observed"
      basisLabel={t('observed')}
      notAvailableLabel={t('notAvailable')}
      detail={detail}
    />
  );
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="quality-tiles" className="flex flex-col gap-3">
        <h2 id="quality-tiles" className="text-card text-text">
          {t('tiles')}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {tile(t('helpful'), t('helpfulDetail'), view.helpful)}
          {tile(t('corrected'), t('correctedDetail'), view.corrected)}
          {tile(t('confirming'), t('confirmingDetail'), view.confirming)}
        </div>
      </section>
      <section aria-labelledby="quality-versions" className="flex flex-col gap-3">
        <h2 id="quality-versions" className="font-display text-section text-text">
          {t('versions.title')}
        </h2>
        <p className="max-w-[72ch] text-body text-text-2">{t('versions.intro')}</p>
        <Versions rows={view.versions} />
      </section>
      <section aria-labelledby="quality-workspaces" className="flex flex-col gap-3">
        <h2 id="quality-workspaces" className="font-display text-section text-text">
          {t('workspaces.title')}
        </h2>
        <p className="max-w-[72ch] text-body text-text-2">{t('workspaces.intro')}</p>
        <Workspaces rows={view.workspaces} />
      </section>
    </div>
  );
}

/** A rate cell: the percent with its basis marker, or the words for too few or none. */
function RateCell({ rate }: { rate: Rate }) {
  const t = useTranslations('ops.quality');
  if (rate.kind === 'none') return <ValueBasis basis="not-available" label={t('notAvailable')} />;
  if (rate.kind === 'few') return <TooFew />;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="tabular-nums">{t('percent', { value: rate.value })}</span>
      <ValueBasis basis="observed" label={t('observed')} />
    </span>
  );
}

function TooFew() {
  const t = useTranslations('ops.quality');
  return <span className="text-text-2">{t('tooFew')}</span>;
}

function VersionCell({ row }: { row: VersionRow }) {
  const t = useTranslations('ops.quality.versions');
  return <span className="font-mono text-meta">{row.templateVersion ?? t('noModel')}</span>;
}

function DeploymentCell({ row }: { row: VersionRow }) {
  const t = useTranslations('ops.quality.versions');
  return row.deployment ?? t('noDeployment');
}

function ReasonsCell({ row }: { row: VersionRow }) {
  const t = useTranslations('ops.quality');
  const tReason = useTranslations('aiFeedback.reasons');
  if (row.total === null) return <TooFew />;
  if (row.reasons.length === 0) return t('noReasons');
  return (
    <ul className="flex flex-col gap-0.5">
      {row.reasons.map(({ code, count }) => (
        <li key={code} className="tabular-nums">
          {t('reasonCount', { reason: tReason(code), count })}
        </li>
      ))}
    </ul>
  );
}

type VersionColumn = keyof Messages['ops']['quality']['versions']['columns'];
// Module-level cell renderers (stable across renders); the component adds the translated headers.
const versionCells: (Omit<DataTableColumn<VersionRow>, 'header'> & { id: VersionColumn })[] = [
  { id: 'version', cell: (row) => <VersionCell row={row} /> },
  { id: 'deployment', cell: (row) => <DeploymentCell row={row} /> },
  { id: 'count', numeric: true, cell: (row) => (row.total === null ? <TooFew /> : row.total) },
  { id: 'helpful', cell: (row) => <RateCell rate={row.helpful} /> },
  { id: 'notHelpful', cell: (row) => <RateCell rate={row.notHelpful} /> },
  { id: 'corrected', cell: (row) => <RateCell rate={row.corrected} /> },
  { id: 'reasons', cell: (row) => <ReasonsCell row={row} /> },
];

function Versions({ rows }: { rows: VersionRow[] }) {
  const t = useTranslations('ops.quality.versions');
  return (
    <DataTable
      caption={t('caption')}
      columns={versionCells.map((column) => ({ ...column, header: t(`columns.${column.id}`) }))}
      rows={rows}
      getRowId={(row) => row.key}
      emptyMessage={t('empty')}
    />
  );
}

// A small workspace's row shows its name and "Too few to show" in every figure, never a number.
const figure = (row: WorkspaceRow, pick: (shown: Extract<WorkspaceRow, { few: false }>) => Rate) =>
  row.few ? <TooFew /> : <RateCell rate={pick(row)} />;

type WorkspaceColumn = keyof Messages['ops']['quality']['workspaces']['columns'];
const workspaceCells: (Omit<DataTableColumn<WorkspaceRow>, 'header'> & { id: WorkspaceColumn })[] = [
  { id: 'workspace', cell: (row) => row.name },
  { id: 'signals', numeric: true, cell: (row) => (row.few ? <TooFew /> : row.signals) },
  { id: 'helpful', cell: (row) => figure(row, (r) => r.helpful) },
  { id: 'corrected', cell: (row) => figure(row, (r) => r.corrected) },
  { id: 'confirming', cell: (row) => figure(row, (r) => r.confirming) },
];

function Workspaces({ rows }: { rows: WorkspaceRow[] }) {
  const t = useTranslations('ops.quality.workspaces');
  return (
    <DataTable
      caption={t('caption')}
      columns={workspaceCells.map((column) => ({ ...column, header: t(`columns.${column.id}`) }))}
      rows={rows}
      getRowId={(row) => row.id}
      emptyMessage={t('empty')}
    />
  );
}
