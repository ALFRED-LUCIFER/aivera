'use client';
// Built from docs/01-design/artboards/Interviews.dc.html (AIV-P2-002). Deviations:
// - Copy follows the plain-words pass (AIV-P1-165 §15), not the artboard's terms.
// - "Guide ready" (AIV-P2-003) shows only once the worker has stored the guide, and opens it on the scorecard page; until
//   then a scheduled interview says "No guide yet", and "Guide could not be generated" when the model could not write
//   one (AGENTS.md 1.6: nothing is claimed that cannot be opened). It sits beside "Start interview" when that shows.
// - The tabs are the shared FilterTabs (a radio group over one table), not two page links; its count sits in a pill.
// - The table is the shared DataTable: its cell padding and middle alignment, not the artboard's 14 px and top.
// - The summary line says "across 2 jobs", not "roles", and the error and loading texts follow the catalogue's one
//   wording ("We could not load the interviews. Try again.", "Loading interviews…"): packages/i18n's copy rules.
// - The summary line carries an "Observed" basis marker, which the artboard lacks (AGENTS.md 1.7), and is left out
//   until an interview is completed rather than saying "0 interviews".
// - An interview with no time ("Not scheduled yet", owner decision of 24 Nov 2026) is not on the artboard: it shows
//   "No time yet", and a Schedule button for admins and recruiters (AIV-P2-007). A completed row has no action.
// - "Scorecard due, 2 days" is a link to the scorecard, not plain text: it is the way to a scorecard whose interview
//   nobody started before its time passed.
// - "Start interview" on an interview that has not started (AIV-P1-165 §12), for its interviewer and for admins and
//   recruiters, where the artboard draws "Guide ready": it marks the interview started and opens its scorecard. It is
//   a secondary button, beside "Schedule" on a row with no time yet.
// - The rounds read "Round 1", "Round 2" and "Round 3", not "Round 1, structured screen" (AIV-P1-165 §12).
// - `empty`, when given, replaces the table while there is no interview at all: a job's Interviews tab says how to
//   choose candidates and offers "Go to ranking" (AIV-P1-165 §12). The artboard draws no empty state.
// - No search field, "Ask Credalent" or assistant panel: the shell leaves them out until they work (AIV-P1-095).
import type { InterviewStatus } from '@credalent/interviews';
import type { Messages } from '@credalent/i18n';
import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import {
  Button,
  Chip,
  DataTable,
  FilterTabs,
  SuccessBanner,
  ValueBasis,
  type ChipTone,
  type DataTableColumn,
} from '@credalent/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { createContext, use, type ReactNode } from 'react';
import {
  parseView,
  rowAction,
  startable,
  VIEWS,
  type InterviewRow,
  type InterviewView,
  type PanelView,
  type PlanNextView,
  type StartView,
} from '../domain/interviews.ts';
import type { MeetingLinkView } from '../domain/meetingLink.ts';
import type { ScheduleView } from '../domain/schedule.ts';
import { MeetingLinkDialog } from './MeetingLinkDialog.tsx';
import { PanelDialog } from './PanelDialog.tsx';
import { ScheduleDialog } from './ScheduleDialog.tsx';

export type InterviewsListView =
  | { status: 'loading' }
  | { status: 'error'; onRetry: () => void }
  | {
      status: 'ready';
      view: InterviewView;
      onViewChange: (view: InterviewView) => void;
      rows: InterviewRow[];
      counts: Record<InterviewView, number>;
      /** People and jobs the completed interviews cover. */
      people: number;
      jobs: number;
      /** The Schedule dialog, for admins and recruiters; null for anyone else (AIV-P2-007). */
      schedule: ScheduleView | null;
      /** The meeting-link dialog, for admins and recruiters; null for anyone else (AIV-P1-197). */
      meetingLink: MeetingLinkView | null;
      /** "Start interview" (AIV-P1-165 §12). */
      start: StartView;
      /** "Plan the next round" (AIV-P2-096). */
      planNext: PlanNextView;
      /** "Add interviewer" and "Not taking part", for admins and recruiters; null for anyone else (AIV-P1-281). */
      panel: PanelView | null;
    };

const glyph = (children: ReactNode) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-3.5 shrink-0"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);
// The artboard's two status icons, and a tick for completed.
const clock = glyph(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>,
);
const microphone = glyph(
  <>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </>,
);
const tick = glyph(<path d="m5 12.5 4.5 4.5L19 7.5" />);

// Colour never alone: every status has its icon and its word (DESIGN.md).
const statuses: Record<InterviewStatus, { tone: ChipTone; icon: ReactNode }> = {
  to_schedule: { tone: 'neutral', icon: clock },
  scheduled: { tone: 'neutral', icon: clock },
  in_progress: { tone: 'info', icon: microphone },
  scorecard_due: { tone: 'warn', icon: clock },
  completed: { tone: 'ok', icon: tick },
  cancelled: { tone: 'neutral', icon: clock },
};

// Module-level cell renderers (stable across renders); the component adds the translated headers.
const cells: (Omit<DataTableColumn<InterviewRow>, 'header'> & { id: keyof Messages['interviews']['columns'] })[] = [
  { id: 'candidate', cell: (row) => <CandidateCell row={row} /> },
  { id: 'round', cell: (row) => <RoundCell row={row} /> },
  { id: 'interviewer', cell: (row) => <InterviewerCell row={row} /> },
  { id: 'when', cell: (row) => <WhenCell row={row} /> },
  { id: 'status', cell: (row) => <StatusCell row={row} /> },
  { id: 'competencies', cell: (row) => <span className="text-meta text-text-2">{row.competencies.join(', ')}</span> },
  { id: 'action', cell: (row) => <ActionCell row={row} /> },
];

/** What a row's actions call: `onSchedule` is null when this member cannot schedule (AIV-P2-007). */
const RowActions = createContext<{
  onSchedule: ((row: InterviewRow) => void) | null;
  start: StartView | null;
  planNext: PlanNextView | null;
  onMeetingLink: ((row: InterviewRow) => void) | null;
  onPanel: PanelView['onOpen'] | null;
}>({ onSchedule: null, start: null, planNext: null, onMeetingLink: null, onPanel: null });

/**
 * Ongoing and completed interviews with what each must investigate (AIV-P2-002). `empty` stands in for the table while
 * there is no interview at all.
 */
export function InterviewsList({
  view,
  empty,
  guest,
}: {
  view: InterviewsListView;
  empty?: ReactNode;
  /** "Invite a guest interviewer" in the Schedule dialog (AIV-P1-281). */
  guest?: ReactNode;
}) {
  const t = useTranslations('interviews');
  const ready = view.status === 'ready';
  const total = ready ? view.counts.ongoing + view.counts.completed : 0;
  const schedule = ready ? view.schedule : null;
  const meetingLink = ready ? view.meetingLink : null;
  const panel = ready ? view.panel : null;
  if (ready && total === 0 && empty) return empty;
  return (
    <div className="flex flex-col gap-6">
      {schedule && (
        <SuccessBanner>
          {schedule.done &&
            t(
              `schedule.done.${schedule.done === 'scheduled' && schedule.canInvite ? 'interviewerEmailed' : schedule.done}`,
            )}
        </SuccessBanner>
      )}
      {meetingLink && <SuccessBanner>{meetingLink.done && t(`meetingLink.done.${meetingLink.done}`)}</SuccessBanner>}
      {ready && (
        <FilterTabs
          label={t('viewsLabel')}
          tabs={VIEWS.map((value) => ({ value, label: t(`views.${value}`), count: view.counts[value] }))}
          value={view.view}
          onValueChange={(value) => view.onViewChange(parseView(value))}
        />
      )}
      <RowActions
        value={{
          onSchedule: schedule?.onOpen ?? null,
          start: ready ? view.start : null,
          planNext: ready ? view.planNext : null,
          onMeetingLink: meetingLink?.onOpen ?? null,
          onPanel: panel?.onOpen ?? null,
        }}
      >
        <DataTable
          caption={t('caption')}
          columns={cells.map((column) => ({ ...column, header: t(`columns.${column.id}`) }))}
          rows={ready ? view.rows : []}
          getRowId={(row) => row.id}
          emptyMessage={
            total === 0 ? t('empty') : t(ready && view.view === 'completed' ? 'emptyCompleted' : 'emptyOngoing')
          }
          loading={view.status === 'loading'}
          loadingLabel={t('loading')}
          {...(view.status === 'error' && {
            error: { message: t('error'), retryLabel: t('retry'), onRetry: view.onRetry },
          })}
        />
      </RowActions>
      {schedule && <ScheduleDialog view={schedule} guest={guest} />}
      {meetingLink && <MeetingLinkDialog view={meetingLink} />}
      {panel && schedule && <PanelDialog view={panel} interviewers={schedule.interviewers} />}
      {/* "Plan the next round" (AIV-P2-096): stays mounted so its outcome is announced. */}
      {ready && (
        <output className="text-meta text-text-2">
          {view.planNext.outcome ? t(`planNextOutcome.${view.planNext.outcome}`) : ''}
        </output>
      )}
      {ready && view.counts.completed > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-meta text-text-2">
          {t('summary', { count: view.counts.completed, people: view.people, jobs: view.jobs })}
          <ValueBasis basis="observed" label={t('observed')} />
        </p>
      )}
    </div>
  );
}

function CandidateCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  const timeZone = useTimeZone();
  const join = row.ownerJoin;
  return (
    <>
      <span className="font-semibold">{row.candidate ?? t('unnamed')}</span>
      <span className="block text-meta text-text-2">{row.job}</span>
      {/* AIV-P1-282: "Huda Client will join · suits Tue 9 Dec 10:00–12:00 (Asia/Dubai)", from the shortlist link. */}
      {join && (
        <span className="block text-meta text-text">
          {[
            t('ownerJoin.willJoin', { client: join.client }),
            ...join.times.map((time) =>
              t('ownerJoin.suits', { start: new Date(time.start), end: new Date(time.end), timeZone }),
            ),
          ].join(' · ')}
        </span>
      )}
    </>
  );
}

function RoundCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  return (
    <>
      <span className="whitespace-nowrap">{row.roundName ?? t('roundNumber', { n: row.round })}</span>
      {/* A round with several interviewers (AIV-P1-281): complete once every one's scorecard is in. */}
      {row.panel && (
        <span className="block text-meta whitespace-nowrap text-text-2">
          {t('panel.progress', { submitted: row.panel.submitted, of: row.panel.of })}
        </span>
      )}
    </>
  );
}

function InterviewerCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  return <span className="whitespace-nowrap">{row.interviewer ?? t('you')}</span>;
}

/** In the workspace time zone, which the IntlProvider carries. An overdue interview shows its day only, as the artboard does. */
function WhenCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  if (!row.scheduledAt) return <span className="text-text-2">{t('when.none')}</span>;
  const at = new Date(row.scheduledAt);
  return (
    <span className="whitespace-nowrap tabular-nums">
      {row.today ? t('when.today', { at }) : t(row.status === 'scorecard_due' ? 'when.day' : 'when.at', { at })}
    </span>
  );
}

function StatusCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  return (
    <Chip {...statuses[row.status]} className="whitespace-nowrap">
      {t(`status.${row.status}`)}
    </Chip>
  );
}

/** The row's action, and for admins and recruiters on an interview still open, its meeting link (AIV-P1-197). */
function ActionCell({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  const { onMeetingLink, onPanel } = use(RowActions);
  const open = row.status !== 'completed' && row.status !== 'cancelled';
  if (!onMeetingLink || !open) return <RowAction row={row} />;
  const name = row.candidate ?? t('unnamed');
  const verb = row.meetingUrl ? 'change' : 'add';
  const interviewer = row.interviewer ?? t('you');
  return (
    <span className="flex flex-wrap items-center gap-2">
      <RowAction row={row} />
      <Button onClick={() => onMeetingLink(row)} aria-label={t(`meetingLink.${verb}For`, { name })}>
        {t(`meetingLink.${verb}`)}
      </Button>
      {/* AIV-P1-281: a scheduled round takes more interviewers; one of several may be marked not taking part. */}
      {onPanel && row.status === 'scheduled' && (
        <Button onClick={() => onPanel(row, 'add')} aria-label={t('panel.addFor', { name })}>
          {t('panel.add')}
        </Button>
      )}
      {onPanel && row.panel && (
        <Button onClick={() => onPanel(row, 'withdraw')} aria-label={t('panel.withdrawFor', { interviewer, name })}>
          {t('panel.withdraw')}
        </Button>
      )}
    </span>
  );
}

function RowAction({ row }: { row: InterviewRow }) {
  const t = useTranslations('interviews');
  const { onSchedule, start, planNext } = use(RowActions);
  const action = rowAction(row, onSchedule !== null);
  const name = row.candidate ?? t('unnamed');
  const starts = start && startable(row, onSchedule !== null) && (
    <Button disabled={start.pending} onClick={() => start.onStart(row.id)} aria-label={t('startFor', { name })}>
      {t('start')}
    </Button>
  );
  // The guide (AIV-P2-003) opens on the scorecard page, beside "Start interview".
  const guideLink = (action?.kind === 'guideReady' || action?.kind === 'guideFailed') && (
    // scorecardHref builds the path from the interview id, which typed routes cannot check.
    <Link
      href={action.href as Route}
      aria-label={t(action.kind === 'guideReady' ? 'guideReadyFor' : 'guideFailedFor', { name })}
      className="inline-flex min-h-10 items-center font-semibold whitespace-nowrap text-text underline underline-offset-2"
    >
      {t(action.kind === 'guideReady' ? 'guideReady' : 'guideFailed')}
    </Link>
  );
  if (starts || action?.kind === 'schedule')
    return (
      <span className="flex flex-wrap gap-2">
        {action?.kind === 'schedule' && (
          <Button onClick={() => onSchedule?.(row)} aria-label={t('schedule.openFor', { name })}>
            {t('schedule.open')}
          </Button>
        )}
        {starts}
        {guideLink}
      </span>
    );
  const { nextRound } = row;
  if (nextRound && planNext) {
    const round = nextRound.name ?? t('roundNumber', { n: nextRound.round });
    return (
      <Button
        disabled={planNext.pending}
        onClick={() => planNext.onPlan(row.id)}
        aria-label={t('planNextFor', { round, name })}
      >
        {t('planNext', { round })}
      </Button>
    );
  }
  if (!action) return null;
  if (action.kind === 'noGuide') return <span className="whitespace-nowrap text-text-2">{t('noGuide')}</span>;
  if (action.kind === 'guideReady' || action.kind === 'guideFailed') return guideLink;
  return (
    // scorecardHref builds the path from the interview id, which typed routes cannot check.
    <Link
      href={action.href as Route}
      className="font-semibold whitespace-nowrap text-text underline underline-offset-2"
    >
      {action.kind === 'openScorecard' ? t('openScorecard') : t('scorecardDueFor', { days: action.days })}
    </Link>
  );
}
