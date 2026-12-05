'use client';

import type { Messages } from '@credalent/i18n';
import { useTranslations } from '@credalent/i18n/react';
import {
  Button,
  buttonClassName,
  Chip,
  ClockIcon,
  DataTable,
  EvidenceHighlight,
  FilterTabs,
  LevelMeter,
  PeopleIcon,
  ProvenanceTag,
  type DataTableColumn,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { VIEWS, rowsInView, type InboxData, type InboxRow, type View } from '../domain/inbox.ts';
import type { InboxBulkView } from '../domain/bulk.ts';
import { InboxBulk } from './InboxBulk.tsx';

// AIV-P1-021: the Inbox, from its artboard (docs/01-design/artboards/Inbox.dc.html). Deviations, each for a later
// ticket or a rule:
// - the source tags are the shared Chip (a pill), not the artboard's 6 px square tag: no shared tag exists yet;
// - the views are the shared FilterTabs, as the ticket asks, not the artboard's pressed pill buttons; "CV needs a look"
//   (AIV-P1-267) is added: the CVs a person must read, linked from Add CVs;
// - the Select column, bulk bar and previews are AIV-P1-023 (InboxBulk.tsx lists its deviations);
// - flags (AIV-P1-022): "Applied to N jobs" is always the info chip (the artboard's warn for five roles has no rule
//   behind it); no "2 duplicates merged" flag (merging is AIV-P1-018, shown on the job's ranking); "The same CV sent to
//   all five jobs. Nothing to inspect yet." replaces the CV-only line only: beside a cited line it would be untrue;
// - "What it rests on" marks only the cited quotes found word for word in the line; a line with none is plain text,
//   and a line resting on CV text alone carries the shared claim tag, never the highlighter (AGENTS.md 1.6);
// - the suggested next step is a link to the person's evidence profile for that job, where its actions are: nothing
//   is assessed, requested or sent from this table;
// - "Import candidates" opens Jobs: importing is per job (the Import artboard is a job's page);
// - no search field and no assistant panel: AIV-P1-049 and AIV-P2-E06, as in the shell.

export type InboxView =
  | { status: 'loading' }
  | { status: 'error'; onRetry: () => void }
  | {
      status: 'ready';
      data: InboxData;
      view: View;
      rows: InboxRow[];
      total: number;
      onViewChange: (view: string) => void;
      onShowMore: () => void;
    };

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const cells: (Omit<DataTableColumn<InboxRow>, 'header'> & { id: keyof Messages['inbox']['columns'] })[] = [
  { id: 'person', cell: (row) => <PersonCell row={row} /> },
  { id: 'appliedTo', cell: (row) => <AppliedToCell row={row} /> },
  { id: 'firstPass', cell: (row) => <FirstPassCell row={row} /> },
  { id: 'restsOn', cell: (row) => <RestsOnCell row={row} /> },
  { id: 'flags', cell: (row) => <FlagsCell row={row} /> },
  { id: 'nextStep', cell: (row) => <NextStepCell row={row} /> },
];

/** New applications, one row per person, strongest first pass first. Nobody is rejected or hidden (AGENTS.md 1.5). */
export function Inbox({ view, bulk }: { view: InboxView; bulk?: InboxBulkView }) {
  const t = useTranslations('inbox');
  const ready = view.status === 'ready' ? view : null;
  const columns = cells.map((column) => ({ ...column, header: t(`columns.${column.id}`) }));
  return (
    <div className="flex flex-col gap-4">
      {bulk && <InboxBulk bulk={bulk} />}
      {ready && ready.data.rows.length > 0 && (
        <FilterTabs
          label={t('viewsLabel')}
          tabs={VIEWS.map((value) => ({
            value,
            label: t(`views.${value}`),
            count: rowsInView(ready.data, value).length,
          }))}
          value={ready.view}
          onValueChange={ready.onViewChange}
        />
      )}
      <DataTable
        caption={t('caption')}
        columns={columns}
        rows={ready?.rows ?? []}
        getRowId={(row) => row.personId}
        {...(bulk &&
          ready && {
            selection: {
              selectedIds: bulk.selectedIds,
              onSelectedIdsChange: bulk.onSelectedIdsChange,
              allLabel: t('bulk.selectAll', { count: ready.rows.length }),
              rowLabel: (row: InboxRow) => t('bulk.selectRow', { name: row.name ?? t('bulk.unnamed') }),
            },
          })}
        emptyMessage={ready && ready.data.rows.length > 0 ? t('emptyView') : t('empty')}
        loading={view.status === 'loading'}
        loadingLabel={t('loading')}
        {...(view.status === 'error' && {
          error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
        })}
        {...(ready &&
          ready.rows.length > 0 && {
            footer: (
              <>
                <span>{t('footer', { shown: ready.rows.length, total: ready.total })}</span>
                {ready.rows.length < ready.total && (
                  <Button size="compact" onClick={ready.onShowMore}>
                    {t('showMore')}
                  </Button>
                )}
              </>
            ),
          })}
      />
    </div>
  );
}

/** The header line: "212 since Friday from 5 sources, merged into 181 people. 38 of them applied to more than one …". */
export function InboxLead({ lead, people }: { lead: InboxData['lead']; people: number }) {
  const t = useTranslations('inbox');
  return (
    <>
      {t('intro')}
      {lead.since && (
        <>
          {' '}
          {t('lead', {
            arrivals: lead.arrivals,
            since: lead.since,
            thisWeek: String(lead.sinceThisWeek),
            sources: lead.sources,
            people,
            several: lead.several,
          })}
        </>
      )}
    </>
  );
}

function PersonCell({ row }: { row: InboxRow }) {
  const t = useTranslations();
  return (
    <>
      <span className="font-semibold">{row.name ?? t('ranking.unnamed')}</span>
      <span className="mt-1 flex flex-wrap gap-1">
        {row.sources.map((source) => (
          <Chip key={source}>{t(`addApplicants.sources.${source}`)}</Chip>
        ))}
      </span>
    </>
  );
}

function AppliedToCell({ row }: { row: InboxRow }) {
  const t = useTranslations('inbox');
  return (
    <>
      <span className="font-semibold">{row.jobTitle}</span>
      <span className="block text-meta text-text-2">
        {t(row.jobs > 1 ? 'jobsBestFit' : 'jobs', { count: row.jobs })}
      </span>
    </>
  );
}

// AIV-P1-022: each flag is an icon and a word, never colour alone (DESIGN.md).
function FlagsCell({ row }: { row: InboxRow }) {
  const t = useTranslations('inbox.flags');
  return (
    <span className="flex flex-wrap gap-1">
      {row.jobs > 1 && (
        <Chip tone="info" icon={<PeopleIcon />}>
          {t('severalJobs', { count: row.jobs })}
        </Chip>
      )}
      {row.submittedAt && (
        <Chip tone="warn" icon={<ClockIcon />}>
          {t('submitted', { at: row.submittedAt })}
        </Chip>
      )}
    </span>
  );
}

function FirstPassCell({ row }: { row: InboxRow }) {
  const t = useTranslations('inbox');
  const { firstPass } = row;
  if (firstPass.status !== 'done') return <span className="text-text-2">{t(`firstPass.${firstPass.status}`)}</span>;
  return (
    <>
      <LevelMeter
        level={firstPass.backed}
        of={firstPass.of}
        label={t('firstPass.backed', { backed: firstPass.backed, of: firstPass.of })}
      />
      <span className="block text-meta text-text-2">{t('firstPass.mustHaves')}</span>
    </>
  );
}

function RestsOnCell({ row }: { row: InboxRow }) {
  const t = useTranslations();
  if (row.firstPass.status !== 'done') return null;
  const { restsOn } = row.firstPass;
  if (restsOn === null) return <span className="text-text-2">{t('inbox.restsOn.unavailable')}</span>;
  if (restsOn.source === 'cv_only')
    return row.sameCv ? t('inbox.restsOn.sameCv', { count: row.jobs }) : t('inbox.restsOn.cvOnly');
  // A line on CV text alone is a claim: labelled so, never the highlighter (AGENTS.md 1.6, DESIGN.md).
  if (restsOn.claim)
    return (
      <>
        <ProvenanceTag provenance="claim" label={t('evidence.provenance.claim')} /> {restsOn.text}
      </>
    );
  // The highlighter marks only the words a source is quoted for, never the AI's own prose (DESIGN.md); one phrase, as
  // the artboard draws it.
  const cited = restsOn.citations.find(({ quote }) => quote !== '' && restsOn.text.includes(quote));
  if (!cited) return restsOn.text;
  const start = restsOn.text.indexOf(cited.quote);
  return (
    <EvidenceHighlight
      text={restsOn.text}
      citations={[{ start, end: start + cited.quote.length, sourceId: cited.itemId }]}
      markLabel={t('inbox.restsOn.markLabel')}
    />
  );
}

function NextStepCell({ row }: { row: InboxRow }) {
  const t = useTranslations('inbox');
  if (row.firstPass.status !== 'done') return null;
  return (
    // profileHref builds the path from opaque ids, which typed routes cannot check.
    <Link href={profileHref(row.personId, row.jobId) as Route} className={buttonClassName('secondary', 'compact')}>
      {t(`nextSteps.${row.firstPass.nextStep}`)}
    </Link>
  );
}
