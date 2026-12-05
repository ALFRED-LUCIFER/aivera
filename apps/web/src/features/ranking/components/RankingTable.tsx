'use client';
// Deviation (AIV-P1-165 §15): copy follows the plain-words pass ("scoring guide", "evidence score", provenance in
// plain words, "N of 100"), not the artboard's terms.
// Deviations from Simple mode's board S.3 (AIV-P1-263, docs/01-design/artboards/SimpleResults.dc.html):
// - the Match cell is "82%" with "up to N if claims hold" under it, a button that opens the side panel, not the board's
//   figure beside a thin bar: the claim range stays in words (AGENTS.md 1.6) and a bar would repeat the panel's ring;
// - the Verified cell is "72% verified" in words, not the board's five-segment meter: a meter of a percentage reads as
//   a rating, and the words say the same with no second encoding to keep in step;
// - the row keeps its cited reason line, the other columns behind "Columns" (AIV-P1-165) and the claims-only bands
//   (AIV-P1-244), which the board does not draw.

import type { Messages } from '@credalent/i18n';
import type { Stage } from '@credalent/intake';
import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import {
  BulkActionBar,
  Button,
  Checkbox,
  DataTable,
  FilterTabs,
  Input,
  Label,
  LevelMeter,
  Select,
  StatusBadge,
  SuccessBanner,
  ValueBasis,
  buttonClassName,
  type DataTableColumn,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { KeyboardEvent, ReactNode } from 'react';
import { evidenceAnchor, profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { scorecardHref } from '@/features/interviews/domain/interviews.ts';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import type { DuplicatesView } from '../domain/duplicates.ts';
import type { CvRetryView } from '@/features/evidence-profile/domain/cvStatus.ts';
import {
  HIDEABLE_COLUMNS,
  labelName,
  rowName,
  type CandidateRow,
  type CandidateScore,
  type HideableColumn,
  type RankingFilters,
} from '../domain/ranking.ts';
import { chosenOrDecided, type ChooseView } from '../domain/choose.ts';
import { saysNothingInspected, type Glance } from '../domain/glance.ts';
import { SUGGESTIONS, bestAt, suggestion, verifiedPercent, type Suggestion } from '../domain/simple.ts';
import { packHref, type PackView } from '../domain/pack.ts';
import { MAX_COMPARE, MIN_COMPARE } from '@/features/compare/domain/compare.ts';
import { MAX_REQUEST, type CompareState } from '../domain/selection.ts';
import { AddToPack } from './AddToPack.tsx';
import { ChooseForInterview } from './ChooseForInterview.tsx';
import { DuplicateActions } from './DuplicateActions.tsx';
import { NotYet, ScoreCell } from './ScoreCell.tsx';
import { StageLine } from './StageLine.tsx';

// AIV-P1-034: the ranked candidates table, from the Candidates artboard (docs/01-design/artboards/Candidates.dc.html).
// Deviations, each for a later ticket or a rule:
// - AIV-P1-256 (owner's word, 4 Dec 2026): the candidate cell shows one status line under the stage line (the shared
//   StatusBadge: icon, words and colour), the same as on the profile's Fit card; the artboard draws none. When it says
//   "nothing inspected yet", the reason line drops its repeated lead and reads "Largest claim: …, claimed at N of 5. A
//   claim counts 0.", still called a claim (AGENTS.md 1.6). Never a verdict, the error or the amber status (1.5);
// - no "Who is ahead, and how sure are we?" proof map chart: AIV-P1-035 (#99);
// - selection and the bulk bar (AIV-P1-036) use the shared DataTable and BulkActionBar: the bar is its own region above
//   the table, shown only while rows are selected, not the table card's top strip; the checkbox column has a
//   "Select all N shown" box where the artboard has a hidden "Compare" header; a row's box is named "Select <name>",
//   not "Select <name> to compare", as it serves every bulk action;
// - Compare takes 2 to 10 selected candidates, not the artboard's 3 (AIV-P1-047, owner decision 26 Nov 2026); outside
//   that, the disabled Compare button reads its reason ("Choose 2 or more to compare"), as a disabled Button does;
// - the bar has "Choose for interview" (AIV-P1-114, deviations in ChooseForInterview.tsx), "Add to decision pack"
//   (AIV-P2-010, deviations in AddToPack.tsx), "Request evidence" (the shared evidence request preview, AIV-P1-038/039,
//   deviations in EvidenceRequestPreview.tsx) and "Compare", which opens the comparison page (AIV-P1-047); "Message"
//   waits for Message candidates. The buttons keep the order they were added in, not the artboard's. Request evidence
//   takes up to 10 at a time (MAX_REQUEST), and past that reads its reason, as Compare does;
// - no "Compare 3 selected" primary button beside "Add candidates": the job header is shared by every job page
//   (AIV-P1-011), and the bar's Compare does the same;
// - only admins and recruiters select: interviewers and hiring owners get no checkboxes (the server decides);
// - the line under each name is the current interview round ("Round 1 on 20 Nov", "Round 1 complete", AIV-P2-007),
//   else the application's intake stage ("New"), not the artboard's "Evidence assessed";
// - "Last review" is "Last scored" (owner's decision): when the stored result last changed (an unchanged re-run stores nothing), in the workspace time zone
//   named in the header (AGENTS.md 3.9); it becomes "Last review" with scorecards (AIV-P2-006, #120);
// - "Next action" says "In shortlist pack" while they are in an undecided pack (AIV-P2-010), which comes after the
//   interview in J3 and so wins, then "Open scorecard" for an interview under way or overdue and "Schedule Round 1" for
//   one with no time (AIV-P2-007) (the artboard's "Round 1 today, 14:00: Open scorecard" waits until it is started),
//   else "Chosen for interview" once a person chose them (AIV-P1-114), otherwise "Not
//   yet available": evidence requests (AIV-P1-039, #103) and the interview guide (AIV-P2-003, "Guide ready") are not
//   built yet, and no value is invented (AGENTS.md 1.7);
// - "Stage: all" and "Missing evidence: any" are native selects, and the Columns menu a disclosure of checkboxes: no
//   menu or popover component exists in @credalent/ui, and a native control keeps its keyboard path; Escape closes it
//   and returns focus to "Columns" (AIV-P1-165 §17);
// - the table opens on "#", name, backed score, meets need and next action; "Weight on Strong evidence" (the artboard's
//   "Confidence": it is the share of the rubric's weight proven by Strong evidence, and says so), "Missing critical
//   evidence" (a count that opens to the competencies) and "Last scored" are in the Columns menu (AIV-P1-165 §9), so the
//   table fits 1280 px without sideways scroll;
// - under each assessed name, one line says what the rank rests on, linking to the cited item on the profile: the
//   competency that adds most to the backed score, or with nothing proven the largest claim, tagged "Claim awaiting
//   validation" (AIV-P1-165 §9, AGENTS.md 1.6); the artboard draws no such line;
// - a candidate not yet scored has one cell saying where the CV is, and the other cells are empty, not seven "Not yet
//   available" pills (AIV-P1-165 §9);
// - "Compare top 3" beside the filters opens the comparison of the three highest ranked (AIV-P1-165 §9), a secondary
//   button: the artboard's primary "Compare 3 selected" is the bulk bar's Compare;
// - one line above the table says how the list is ordered, with the "Observed" value-basis marker (AGENTS.md 1.7), and
//   the full explanation (the long intro, the band rule and the scores' basis) opens under "How this is ordered", a
//   native disclosure, closed until opened (AIV-P1-255, owner's word, 4 Dec 2026). The artboard draws the intro as a
//   paragraph under the title and no basis line;
// - candidates not yet assessed stay listed after the ranked ones (AGENTS.md 1.5), each saying where its CV is with an
//   icon and a word ("Reading the CV…", "We could not read this CV. Try again." with a secondary "Try again",
//   AIV-P1-165 §7 and AIV-P1-134), or "Not yet scored" when nothing is known of a CV; an unnamed applicant shows the
//   CV's file name; "Assessing N CVs" sits above the table while any CV is read or assessed, and the footer counts
//   every row ("5 of 6 assessed");
// - that line sits under the stages, not under the title: the job header is shared by every job page (AIV-P1-011);
// - when every assessed candidate's backed score is 0, the line is the "Not verified" tag and its sentence, saying the
//   order rests on claims, and the disclosure states that rule (AIV-P1-165 §9, AIV-P1-255; owner decision (a), 28 Nov:
//   claims still count zero): the artboard draws no such state;
// - no Credalent assistant panel: the assistant is AIV-P2-028 (#142);
// - admins and recruiters see a row's duplicates under the name (AIV-P1-018; deviations in DuplicateActions.tsx).
// - admins and recruiters get a secondary "Re-assess" under a scored row's score (AIV-P1-201, owner request 30 Nov 2026),
//   which the artboard does not draw; the row keeps its score and says it is being assessed again.
// - candidates whose evidence score is 0 are grouped under "Claims only · up to N–M" band headings, read "Tied #4–6"
//   (or "Claims only" when alone in their band) and "up to N–M" in place of one rank and an exact "up to"
//   (AIV-P1-277), and are listed in application order (AIV-P1-160 option A, AIV-P1-244); the band width and its
//   basis, "Observed", are stated under "How this is ordered" (AIV-P1-255). The artboard draws a strictly ordered
//   list. The band header row has no artboard style: it takes the table header's subtle surface and the meta size,
//   semibold, in ink.

export type RankingTableView =
  | { status: 'loading' }
  | { status: 'error'; onRetry: () => void }
  | {
      status: 'ready';
      jobId: string;
      awaitingRubric: boolean;
      /** Every applicant, before filters. */
      total: number;
      /** The rule that really ordered the rows: 'claims' when every backed score is 0 (AIV-P1-165 §9). */
      orderBasis: 'backed' | 'claims' | 'none';
      /** A claims-only row's band, for the rule line and its width (AIV-P1-244); null when no backed score is 0. */
      claimsBand: CandidateScore['band'];
      /** Rows matching the filters and how many of them are assessed: "5 of 6 assessed" (AIV-P1-165 §7). */
      matching: number;
      assessed: number;
      /** Every row whose CV is being read or assessed: "Assessing N CVs". */
      assessing: number;
      /** A search or filter is set, so the counts are of the matching rows only. */
      filtered: boolean;
      /** The rows shown: the first 7 matching until "Show all". */
      rows: CandidateRow[];
      filters: RankingFilters;
      onFiltersChange: (change: Partial<RankingFilters>) => void;
      counts: Record<Suggestion, number>;
      panelId: string | null;
      onPanelChange: (personId: string) => void;
      stages: Stage[];
      missingChoices: string[];
      onShowAll: () => void;
      hidden: HideableColumn[];
      onToggleColumn: (column: HideableColumn) => void;
      /** "Compare top 3": the comparison of the three highest ranked; null while it is not offered. */
      compareTopHref: Route | null;
      /** Null when this member has no bulk action: no checkboxes and no bar (AIV-P1-036). */
      selection: {
        selectedIds: string[];
        onSelectedIdsChange: (ids: string[]) => void;
        notShown: number;
        /** Null while Compare is not offered (its flag). */
        compare: CompareState | null;
        onCompare: () => void;
      } | null;
    };

type ColumnId = keyof Messages['ranking']['columns'];

/** What a bulk action hands the bar's onPreview: which action, and the ids it acts on. */
type BulkPreview = { action: 'choose' | 'pack' | 'request' | 'compare'; ids: readonly string[] };

/** "Request evidence" (AIV-P1-038/039): opens its preview for the selected applications; the app renders the preview. */
export type RequestEvidenceView = {
  onPreview: (applicationIds: readonly string[]) => void;
  onCancel: () => void;
  preview: ReactNode;
};

// A row not yet scored says where its CV is once, in the score cell; its other cells stay empty (AIV-P1-165 §9).
const scored = (render: (score: CandidateScore) => ReactNode) => (row: CandidateRow) =>
  row.score ? render(row.score) : null;

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const cells: (Omit<DataTableColumn<CandidateRow>, 'header'> & { id: ColumnId })[] = [
  { id: 'rank', cell: scored((s) => <RankCell score={s} />) },
  { id: 'candidate', cell: (row) => <NameCell row={row} /> },
  { id: 'score', cell: (row) => <ScoreCell row={row} /> },
  { id: 'verified', cell: scored((s) => <VerifiedCell score={s} />) },
  { id: 'suggestion', cell: scored((s) => <SuggestionBadge score={s} />) },
  { id: 'meetsNeed', cell: scored((s) => <MeetsNeedCell score={s} />) },
  { id: 'confidence', cell: scored((s) => <ConfidenceCell score={s} />) },
  { id: 'missing', cell: scored((s) => <MissingCell score={s} />) },
  // shortcut: "Last scored" is the latest assessment; rename it "Last review" and add scorecards with AIV-P2-006 (#120).
  { id: 'lastScored', cell: scored((s) => <ScoredCell score={s} />) },
  // shortcut: only packs and "Chosen for interview" so far; evidence requests (AIV-P1-039) and later rounds
  // (AIV-P2-007) add theirs.
  {
    id: 'nextAction',
    cell: (row) =>
      row.score || row.inPack || row.interview || chosenOrDecided(row.stage) ? <NextActionCell row={row} /> : null,
  },
];

/**
 * Who is ahead and how sure we are. Every applicant stays visible; ranking orders attention (AGENTS.md 1.5).
 * `duplicates` drives the rows' merge and undo previews (AIV-P1-018); `choose` and `pack`, when this member may use
 * them, the previews of "Choose for interview" (AIV-P1-114) and "Add to decision pack" (AIV-P2-010).
 */
export function RankingTable({
  view,
  duplicates,
  choose,
  pack,
  request,
  retry,
}: {
  view: RankingTableView;
  duplicates?: DuplicatesView;
  choose?: ChooseView | undefined;
  pack?: PackView | undefined;
  request?: RequestEvidenceView | undefined;
  /** "Try again" on a CV that could not be read or assessed (AIV-P1-134); a row offers it only when the server allows. */
  retry?: CvRetryView | undefined;
}) {
  const t = useTranslations('ranking');
  const timeZone = useTimeZone();
  const ready = view.status === 'ready' ? view : null;
  const selection = ready?.selection;
  const columns = cells
    .filter((column) => !(ready && isHideable(column.id) && ready.hidden.includes(column.id)))
    .map((column) => ({
      ...column,
      ...(column.id === 'candidate' && ready && { cell: nameCell(ready.jobId, duplicates) }),
      ...(column.id === 'score' && ready && { cell: scoreCell(retry, ready) }),
      // The date column names the workspace time zone it shows (AGENTS.md 3.9).
      header: column.id === 'lastScored' ? t('lastScoredIn', { timeZone }) : t(`columns.${column.id}`),
    }));

  return (
    <div className="flex flex-col gap-4 self-stretch">
      {/* One line (AIV-P1-255): how the list is ordered and its basis; the detail is one keystroke away. */}
      <div className="flex flex-wrap items-center gap-x-3 text-body text-text-2">
        {ready?.orderBasis === 'claims' ? (
          <>
            <StatusBadge status="informational" label={t('allZero.tag')} />
            <span className="font-semibold text-text">{t('allZero.banner')}</span>
          </>
        ) : (
          <span>{t('introShort')}</span>
        )}
        <ValueBasis basis="observed" label={t('observed')} />
        {/* Open, it takes the row under the line; its state is in neither the URL nor browser storage. */}
        <details className="open:basis-full">
          <summary className="w-fit cursor-pointer rounded-xs py-2 text-text underline underline-offset-2">
            {t('howOrdered')}
          </summary>
          <div className="flex max-w-[72ch] flex-col gap-2 pb-1 text-meta leading-6">
            <p>
              {ready?.orderBasis === 'claims' && ready.claimsBand
                ? t('allZero.order', { width: ready.claimsBand.width })
                : t('intro')}
            </p>
            {ready?.claimsBand && (
              // Inline, not flex: a flex row puts the marker alone on a line above this long rule.
              <p>
                <ValueBasis basis="observed" label={t('observed')} />{' '}
                {t('bands.rule', { width: ready.claimsBand.width, date: ready.claimsBand.measured })}
              </p>
            )}
            <p>{t('basis')}</p>
          </div>
        </details>
      </div>
      {ready?.awaitingRubric && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-border bg-surface-subtle px-3.5 py-3 text-body text-text">
          <span className="font-semibold">{t('awaitingRubric')}</span>
          {/* jobPageHref builds the path from the job id, which typed routes cannot check. */}
          <Link href={jobPageHref(ready.jobId, 'rubric') as Route} className="underline underline-offset-3">
            {t('sendRubric')}
          </Link>
        </p>
      )}
      {duplicates && <SuccessBanner>{duplicates.done && t(`duplicates.done.${duplicates.done}`)}</SuccessBanner>}
      {ready && ready.total > 0 && (
        <>
          <h2 className="font-display text-section text-text">{t('simple.everyone')}</h2>
          {/* AIV-P1-263: each bucket narrows the list shown; every row keeps its overall rank and nothing changes. */}
          <FilterTabs
            label={t('simple.filterLabel')}
            value={ready.filters.suggestion}
            onValueChange={(value) => ready.onFiltersChange({ suggestion: SUGGESTIONS.find((s) => s === value) ?? '' })}
            tabs={[
              { value: '', label: t('simple.filterAll'), count: ready.total },
              ...SUGGESTIONS.map((s) => ({ value: s, label: t(`suggestion.${s}`), count: ready.counts[s] })),
            ]}
          />
          <Toolbar view={ready} />
        </>
      )}
      {choose && <SuccessBanner>{choose.done !== null && t('choose.done', { count: choose.done })}</SuccessBanner>}
      {choose && <ChooseForInterview view={choose} />}
      {pack && ready && (
        <SuccessBanner>
          {pack.done && (
            <>
              {t('pack.done', { count: pack.done.added, name: pack.done.name })}{' '}
              {/* packHref builds the path from opaque ids, which typed routes cannot check. */}
              <Link href={packHref(ready.jobId, pack.done.packId) as Route} className="underline underline-offset-3">
                {t('pack.open')}
              </Link>
            </>
          )}
        </SuccessBanner>
      )}
      {pack && <AddToPack view={pack} />}
      {request?.preview}
      {selection && (
        <BulkActionBar<BulkPreview>
          label={t('bulk.label')}
          selectedIds={selection.selectedIds}
          selectedLabel={t('bulk.selected', { count: selection.selectedIds.length })}
          hiddenLabel={selection.notShown > 0 ? t('bulk.notShown', { count: selection.notShown }) : undefined}
          previewNote={t('bulk.previewNote')}
          actions={[
            ...(choose
              ? [
                  {
                    id: 'chooseForInterview',
                    label: t('bulk.choose'),
                    preview: (ids: readonly string[]) => ({ action: 'choose' as const, ids }),
                  },
                ]
              : []),
            ...(pack
              ? [
                  {
                    id: 'addToPack',
                    label: t('bulk.pack'),
                    preview: (ids: readonly string[]) => ({ action: 'pack' as const, ids }),
                  },
                ]
              : []),
            ...(request
              ? [
                  {
                    id: 'requestEvidence',
                    label:
                      selection.selectedIds.length > MAX_REQUEST
                        ? t('bulk.requestTooMany', { max: MAX_REQUEST })
                        : t('bulk.request'),
                    disabled: selection.selectedIds.length > MAX_REQUEST,
                    preview: (ids: readonly string[]) => ({ action: 'request' as const, ids }),
                  },
                ]
              : []),
            ...(selection.compare
              ? [
                  {
                    id: 'compare',
                    label: t(`bulk.compare.${selection.compare}`, { min: MIN_COMPARE, max: MAX_COMPARE }),
                    disabled: selection.compare !== 'ready',
                    preview: (ids: readonly string[]) => ({ action: 'compare' as const, ids }),
                  },
                ]
              : []),
          ]}
          // Compare changes nothing: it opens the comparison of the selected candidates. The others open their previews,
          // one at a time, so the view never has two Confirm buttons (AGENTS.md 4: one primary button per view).
          onPreview={({ action, ids }) => {
            if (action === 'compare') return selection.onCompare();
            const previews = { choose, pack, request };
            for (const other of ['choose', 'pack', 'request'] as const)
              if (other !== action) previews[other]?.onCancel();
            previews[action]?.onPreview(ids);
          }}
        />
      )}
      {ready && ready.assessing > 0 && (
        <output className="flex flex-wrap items-center gap-2 text-body text-text">
          <StatusBadge status="informational" label={t('assessing', { count: ready.assessing })} />
        </output>
      )}
      <DataTable
        caption={t('caption')}
        columns={columns}
        rows={ready?.rows ?? []}
        getRowId={(row) => row.id}
        // Claims-only rows share a tied band of the "up to" score (AIV-P1-244): a row-group header in ink names it.
        group={{
          key: (row) => (row.score?.band ? `${row.score.band.from}` : null),
          heading: (row) => t('bands.heading', { from: row.score?.band?.from ?? 0, to: row.score?.band?.to ?? 0 }),
        }}
        {...(selection && {
          selection: {
            selectedIds: selection.selectedIds,
            onSelectedIdsChange: selection.onSelectedIdsChange,
            allLabel: t('bulk.selectAll', { count: ready?.rows.length ?? 0 }),
            rowLabel: (row: CandidateRow) =>
              t('bulk.selectRow', {
                name: labelName(row, t('unnamed'), t('nameNotReadFile', { file: row.fileName ?? '' })),
              }),
          },
        })}
        emptyMessage={ready && ready.total > 0 ? t('emptyFiltered') : t('empty')}
        loading={view.status === 'loading'}
        loadingLabel={t('loading')}
        {...(ready &&
          ready.matching > 0 && {
            footer: (
              <>
                <span>
                  {t('footer', { assessed: ready.assessed, total: ready.matching, filtered: String(ready.filtered) })}
                </span>
                {ready.rows.length < ready.matching && (
                  <Button size="compact" onClick={ready.onShowAll}>
                    {t('showAll', { count: ready.matching })}
                  </Button>
                )}
              </>
            ),
          })}
        {...(view.status === 'error' && {
          error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
        })}
      />
    </div>
  );
}

function Toolbar({ view }: { view: Extract<RankingTableView, { status: 'ready' }> }) {
  const t = useTranslations('ranking');
  const { filters, onFiltersChange } = view;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-80 min-w-55 flex-1">
          <Label htmlFor="ranking-search" className="sr-only">
            {t('search')}
          </Label>
          <svg {...icon} strokeWidth={2} className={iconAt}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <Input
            id="ranking-search"
            type="search"
            className="ps-9"
            placeholder={t('search')}
            value={filters.query}
            onChange={(event) => onFiltersChange({ query: event.target.value })}
          />
        </div>
        <Label htmlFor="ranking-stage" className="sr-only">
          {t('stageFilter')}
        </Label>
        <span className="relative">
          <svg {...icon} strokeWidth={2} className={iconAt}>
            {filterLines}
          </svg>
          <Select
            id="ranking-stage"
            className="w-auto ps-9"
            value={filters.stage}
            onChange={(event) => onFiltersChange({ stage: view.stages.find((s) => s === event.target.value) ?? '' })}
          >
            <option value="">{t('stageAll')}</option>
            {view.stages.map((stage) => (
              <option key={stage} value={stage}>
                {t('stageOption', { stage: t(`stages.${stage}`) })}
              </option>
            ))}
          </Select>
        </span>
        <Label htmlFor="ranking-missing" className="sr-only">
          {t('missingFilter')}
        </Label>
        <span className="relative">
          <svg {...icon} strokeWidth={2} className={iconAt}>
            {filterLines}
          </svg>
          <Select
            id="ranking-missing"
            className="w-auto ps-9"
            value={filters.missing}
            onChange={(event) => onFiltersChange({ missing: event.target.value })}
          >
            <option value="">{t('missingAny')}</option>
            {view.missingChoices.map((name) => (
              <option key={name} value={name}>
                {t('missingOption', { name })}
              </option>
            ))}
          </Select>
        </span>
        {/* "Compare top 3" moved to the page's header with Simple mode (AIV-P1-263, board S.3). */}
        {/* shortcut: a native disclosure, so a click outside does not close it; use a menu component once
            @credalent/ui has one. */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape bubbles up from the
            summary and the checkboxes inside; the disclosure itself takes no other input */}
        <details className="relative ms-auto" onKeyDown={closeOnEscape}>
          <summary className={buttonClassName('secondary')}>
            <svg {...icon} className="size-4">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16M15 4v16" />
            </svg>
            {t('columnsMenu')}
          </summary>
          <fieldset className="absolute end-0 z-20 mt-1 flex min-w-56 flex-col rounded-card border border-border bg-surface-raised px-3 py-2 shadow-pop">
            <legend className="sr-only">{t('columnsLegend')}</legend>
            {HIDEABLE_COLUMNS.map((column) => (
              <Checkbox
                key={column}
                checked={!view.hidden.includes(column)}
                onChange={() => view.onToggleColumn(column)}
                label={t(`columns.${column}`)}
              />
            ))}
          </fieldset>
        </details>
      </div>
    </div>
  );
}

// The artboard's icons (Candidates.dc.html): decorative, as the label names each control.
const icon = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;
const iconAt = 'pointer-events-none absolute start-3 top-3 z-10 size-4 text-text-3';
const filterLines = <path d="M4 6h16M7 12h10M10 18h4" />;
const isHideable = (id: string): id is HideableColumn => HIDEABLE_COLUMNS.some((column) => column === id);

/** Escape closes the Columns menu and returns focus to its button (AIV-P1-165 §17). */
function closeOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
  const menu = event.currentTarget;
  if (event.key !== 'Escape' || !menu.open) return;
  menu.open = false;
  menu.querySelector('summary')?.focus();
}

// The candidate cell with the job its profile link opens for and the rows' duplicate actions, built outside render's
// component definitions.
const nameCell = (jobId: string, duplicates?: DuplicatesView) => (row: CandidateRow) => (
  <NameCell row={row} jobId={jobId} duplicates={duplicates} />
);
// The match opens the row in the side panel (AIV-P1-263), by mouse or by Enter.
const scoreCell =
  (
    retry: CvRetryView | undefined,
    panel: Pick<Extract<RankingTableView, { status: 'ready' }>, 'panelId' | 'onPanelChange'>,
  ) =>
  (row: CandidateRow) => (
    <ScoreCell
      row={row}
      retry={retry}
      shown={panel.panelId === row.personId}
      onShow={() => panel.onPanelChange(row.personId)}
    />
  );

function NameCell({
  row,
  jobId,
  duplicates,
}: {
  row: CandidateRow;
  jobId?: string;
  duplicates?: DuplicatesView | undefined;
}) {
  const t = useTranslations('ranking');
  // An unread CV's file name is not a person's name (AIV-P1-172): it is the secondary line, on the page only.
  const name = rowName(row, t('unnamed'), t('nameNotRead'));
  const best = row.score && bestAt(row.score.skills);
  return (
    <>
      {jobId ? (
        // profileHref builds the path from opaque ids, which typed routes cannot check.
        <Link
          href={profileHref(row.personId, jobId) as Route}
          className="font-semibold text-text underline-offset-2 hover:underline"
        >
          {name}
        </Link>
      ) : (
        <span className="font-semibold">{name}</span>
      )}
      {row.fileName && <span className="block text-meta text-text-2">{row.fileName}</span>}
      <span className="block text-meta text-text-2">
        <StageLine row={row} />
      </span>
      {/* Simple mode (AIV-P1-263): the suggestion column carries the status; the name says what they are best at. */}
      {best && <span className="block text-meta text-text-2">{t('simple.bestAt', { skill: best })}</span>}
      {jobId && row.score?.reason && (
        <ReasonLine reason={row.score.reason} glance={row.score.glance} personId={row.personId} jobId={jobId} />
      )}
      {row.duplicates && duplicates && (
        <DuplicateActions rowId={row.id} duplicates={row.duplicates} view={duplicates} />
      )}
    </>
  );
}

/**
 * Why the row ranks where it does, in one line citing the evidence item on the profile (AIV-P1-165 §9). A claim is
 * tagged a claim and said to count 0: it never reads as backing (AGENTS.md 1.6). Under a status that already says
 * nothing was inspected (AIV-P1-256) the claim's line is short: "Largest claim: …, claimed at N of 5. A claim counts 0."
 */
function ReasonLine({
  reason,
  glance,
  personId,
  jobId,
}: {
  reason: NonNullable<CandidateScore['reason']>;
  glance: Glance | undefined;
  personId: string;
  jobId: string;
}) {
  const t = useTranslations();
  const short = reason.claim && saysNothingInspected(glance);
  return (
    <span className="mt-1 flex max-w-[64ch] flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-text-2">
      {/* Neutral words, as on the profile and in Compare: the amber pill read as a failed check (#677 §10, §11). */}
      {reason.claim && !short && <span className="font-semibold text-text">{t('evidence.provenance.claim')}</span>}
      <span>
        {t(short ? 'ranking.reason.claimShort' : reason.claim ? 'ranking.reason.claim' : 'ranking.reason.backed')}{' '}
        {/* Built from opaque ids, which typed routes cannot check. */}
        <Link
          href={`${profileHref(personId, jobId)}#${evidenceAnchor(reason.itemId)}` as Route}
          className="text-text underline underline-offset-2"
        >
          {reason.competency}
        </Link>
        {t(reason.claim ? 'ranking.reason.claimLevel' : 'ranking.reason.backedLevel', { level: reason.level })}
      </span>
    </span>
  );
}

/**
 * A shared claims-only band reads "Tied #4–6" and a claims-only row alone in its band "Claims only": never a rank that
 * reads as a lead on claims (AIV-P1-277, AGENTS.md 1.6). Only backed candidates show a bare rank.
 */
function RankCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  return (
    <span className="whitespace-nowrap text-text-2 tabular-nums">
      {score.tiedTo ? t('tied', { from: score.rank, to: score.tiedTo }) : score.band ? t('claimsOnly') : score.rank}
    </span>
  );
}

function VerifiedCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  const percent = verifiedPercent(score);
  return percent === null ? (
    <NotYet />
  ) : (
    <span className="whitespace-nowrap tabular-nums">{t('simple.verifiedCell', { percent })}</span>
  );
}

/** A suggestion orders attention: "Interview" reads supported, every other one informational, never a warning (1.5). */
export function SuggestionBadge({ score }: { score: Pick<CandidateScore, 'backedScore' | 'verifiedScore'> }) {
  const t = useTranslations('ranking');
  const bucket = suggestion(score);
  return (
    <StatusBadge status={bucket === 'interview' ? 'supported' : 'informational'} label={t(`suggestion.${bucket}`)} />
  );
}

export function MeetsNeedCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  return (
    <LevelMeter
      level={score.meetsNeed}
      of={score.competencyCount}
      label={t('meetsNeed', { meets: score.meetsNeed, count: score.competencyCount })}
    />
  );
}

function ConfidenceCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  return t(`confidence.${score.confidence}`);
}

function MissingCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  if (score.missing.length === 0) return <span className="text-meta text-text-2">{t('noneMissing')}</span>;
  // A native disclosure: the count opens to the competencies, by mouse or keyboard (AIV-P1-165 §9).
  return (
    <details className="min-w-36 text-meta text-text-2">
      <summary className="cursor-pointer rounded-xs text-text underline underline-offset-2">
        {t('missingCount', { count: score.missing.length })}
      </summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {score.missing.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </details>
  );
}

export function NextActionCell({ row }: { row: CandidateRow }) {
  const t = useTranslations('ranking');
  if (row.inPack) return <span>{t('pack.inPack')}</span>;
  // AIV-P2-007: an interview under way or overdue opens its scorecard; one with no time is scheduled on Interviews.
  const { interview } = row;
  if (interview?.status === 'in_progress' || interview?.status === 'scorecard_due')
    return (
      // scorecardHref builds the path from the interview id, which typed routes cannot check.
      <Link
        href={scorecardHref(interview.id) as Route}
        className="font-semibold text-text underline underline-offset-2"
      >
        {t('openScorecard')}
      </Link>
    );
  if (interview?.status === 'to_schedule')
    return (
      <Link href="/app/interviews" className="font-semibold text-text underline underline-offset-2">
        {t('scheduleRound', { round: interview.roundName ?? t('roundNumber', { n: interview.round }) })}
      </Link>
    );
  // Chosen for interview, or past Round 1 by the hiring owner's decision (AIV-P2-012): the stage is the next action's state.
  return chosenOrDecided(row.stage) ? <span>{t(`stages.${row.stage}`)}</span> : <NotYet />;
}

function ScoredCell({ score }: { score: CandidateScore }) {
  const t = useTranslations('ranking');
  return <span className="whitespace-nowrap tabular-nums">{t('scoredOn', { value: score.assessedAt })}</span>;
}
