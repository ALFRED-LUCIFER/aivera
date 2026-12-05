'use client';
// AIV-P1-264: the page is Simple mode's "Candidate at a glance", board S.4
// (docs/01-design/artboards/SimpleCandidate.dc.html): the header, the summary, then "Why", "Where {name} stands" and
// "Ask in the interview" beside "Skills" and "The proof behind it" (Glance.tsx, SuggestedQuestions, EvidenceCards, each
// with its deviations). Deviations here:
// - the header keeps "Previous candidate", "Next candidate" and "Start interview" or "Open scorecard" beside "Compare
//   with #2 and #3" (AIV-P1-165 §11, §12), and the job line adds the application's stage and "Correct name";
// - "Compare with #2 and #3" compares with the two highest-ranked other assessed candidates, so a candidate who is not
//   #1 reads "Compare with #1 and #2"; none is offered before the candidate is assessed;
// - "On this page" links each section, which the board does not draw (AIV-P1-165 §11);
// - no Credalent assistant panel: AIV-P2-028 (#142);
// - below the proof, "Full detail" keeps today's page, which the board does not draw: the fit with the full
//   ScoreWithUncertainty line and "Why they are ranked here", "Against what the job needs", listed profiles, the
//   interview history and score changes (AIV-P1-046), notes, duplicate notes and their resolution (on the evidence
//   cards), "Correct name", the CV's status and "Try again", and "Across your jobs". Its deviations follow.
// Deviation (AIV-P1-202): "Correct name" sits after the job line in the shared header, not beside the name.
// Deviation (AIV-P1-165 §15): copy follows the plain-words pass ("scoring guide", "evidence score", provenance in
// plain words, "N of 100"), not the artboard's terms.

import { useTranslations } from '@credalent/i18n/react';
import {
  Button,
  buttonClassName,
  Card,
  EvidenceHighlight,
  ScoreWithUncertainty,
  StatusBadge,
  SuccessBanner,
  ValueBasis,
} from '@credalent/ui';
import type { Route } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { AiFeedback, type FeedbackTarget, type FeedbackView } from '@/features/ai-feedback';
import { jobPageHref } from '@/features/job-header/domain/jobHeader.ts';
import { PageHeader } from '@/features/shell';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import type { ProfileActions } from '../domain/actions.ts';
import type { CvRetryView, CvView } from '../domain/cvStatus.ts';
import type { DuplicateView } from '../domain/duplicates.ts';
import type { NameView } from '../domain/name.ts';
import { evidenceAnchor, SECTIONS, type Fit, type ProfileData } from '../domain/profile.ts';
import type { HistoryView, RolesView } from '../domain/history.ts';
import { AcrossJobs } from './AcrossJobs.tsx';
import { AgainstNeed } from './AgainstNeed.tsx';
import { CorrectName } from './CorrectName.tsx';
import { CvStatusLine } from './CvStatusLine.tsx';
import { EvidenceCards } from './EvidenceCards.tsx';
import { CompareLink, GlanceActions, GlanceSummary, GlanceWhy, SkillBars, WhereTheyStand } from './Glance.tsx';
import { ListedProfiles } from './ListedProfiles.tsx';
import { ScoreHistory } from './ScoreHistory.tsx';

// Deviation (AIV-P1-256, owner's word, 4 Dec 2026): the Fit card opens with one status line (the shared StatusBadge:
// icon, words and colour), the same as on the candidate's ranking row. The artboard draws none on the fit block. It is
// never a verdict, never the error or the amber status, and never highlighted (AGENTS.md 1.5, 1.6).
// Deviation (AIV-P1-256, scope widened by the owner, 4 Dec 2026): above it, what the CV itself says (CvFacts: the
// current position, and the CV statements this job does not score), marked as CV statements, not verified; and a
// GitHub profile not read yet is listed like one that could not be read (ListedProfiles). The artboard draws none.

// AIV-P1-043: the top of the candidate evidence profile, from the Candidate artboard
// (docs/01-design/artboards/Candidate.dc.html): breadcrumb, name, subtitle, the fit block and "Why she is ranked here".
// "Against what the job needs" under it is AgainstNeed (AIV-P1-044) and "Competency by competency" is EvidenceCards
// (AIV-P1-045), each with its own deviations.
// Deviations, each for a later ticket or a rule:
// - no "Compare" button: a comparison starts from the candidates ticked on the ranking (AIV-P1-047), and one
//   candidate alone is nothing to compare;
// - no "Request evidence" button, preview card or "sent" note: the drafted preview is AIV-P1-038 (#102) and sending is
//   AIV-P1-039 (#103); no preview is faked here;
// - the one primary button is the summary's "Invite to interview", beside "Add to shortlist" (AIV-P1-264): each opens
//   the ranking's own preview (`banner`), and nothing changes until a person confirms;
// - "Previous candidate" and "Next candidate", in the ranking's order, "Start interview" or "Open scorecard" for a
//   candidate with an open interview, "Correct name" and the "On this page" links, none of which the artboard draws
//   (AIV-P1-165 §8, §11, §12);
// - "Candidates" in the breadcrumb links to Candidates (all jobs, AIV-P1-048) only for members who may open it (admins and
//   recruiters); for a hiring owner or interviewer it stays text;
// - the subtitle is the job and the application's intake stage ("Senior AI Engineer · New"), not "Round 1 complete · in
//   the Round 2 shortlist pack": rounds are AIV-P2-007 (#121) and the pack line AIV-P2-011 (#125);
// - the feature folder is `evidence-profile`, not the ticket's `candidate-profile`: every `features/candidate-*` folder is
//   candidate-site code to the architecture rules (ADR-009), which may not read the recruiter session;
// - "Roles without an approved rubric are not assessed." says "Jobs": the catalogue never calls a job a role
//   (packages/i18n/test/copy.test.ts);
// - "her" and "she" are "their" and "they": a person's gender is not recorded (ticket: pronoun-neutral copy);
// - "rank 1 of 64" counts the candidates the ranking lists (assessed on the approved rubric version), as the ranked table does;
// - a cited phrase is highlighted under its statement with its source's label, not inside the sentence: statements
//   cite an evidence item's quoted words (AIV-P1-033). It links to that item on its evidence card (AIV-P1-045), the
//   first card that cites it when it backs two competencies, and stays plain text if no card cites the item;
// - "Summary generated without AI" shows when the explanation is the template (AIV-P1-033), which the artboard does not draw;
// - the fit line sits beside the big score, under the bar, not under both: it is the shared ScoreWithUncertainty's caption;
// - a line under the fit gives the figures' basis, "Observed" (AGENTS.md 1.7), which the artboard does not draw;
// - the big score is the 28 px title size, not 40 px, and the card's padding is the shared Card's 16 px, not 24 px:
//   the tokens and @credalent/ui have neither;
// - the subtitle is the 14/20 px body size, not 15/22 px, and the "Why" heading the 16 px card size, not 15 px: the
//   tokens have no 15 px step;
// - a candidate not yet scored on the approved rubric shows where their CV is ("Reading the CV…", "We could not read
//   this CV. Try again.", AIV-P1-165 §7 and AIV-P1-134) with a secondary "Try again" for admins and recruiters, or
//   "Not yet scored", basis "Not yet available" (AGENTS.md 1.7), when nothing is known of a CV;
// - until a name is read from the CV, the name is the uploaded file's name (admins and recruiters), never "Unnamed
//   applicant" (AIV-P1-165 §7);
// - a line under the fit card says how many CV lines could not be cited, so were not mapped (AIV-P1-156), which the
//   artboard does not draw;
// - "Needs live verification" is the page's `children`, SuggestedQuestions (AIV-P1-113), headed "Interview questions"
//   (AIV-P1-165 §11), with its own deviations;
// - "Interview history and score changes" (ScoreHistory) and "Across your roles" (AcrossJobs, headed "Across your
//   jobs") are full-width cards under "Interview questions", not a right column (AIV-P1-046), each with its own deviations;
// - "Notes" (NotesPanel, AIV-P1-208) is a full-width card below the interview history, which the artboard does not draw;
// - a GitHub profile the CV lists that could not be read is a claim card under the evidence (ListedProfiles,
//   AIV-P1-179), with its own deviations;
// - no Credalent assistant panel or "Ask Credalent": AIV-P2-028 (#142); the sidebar, search and top bar are the shell's;
// - "Helpful", "Not helpful" and "Correct…" under the fit line and under "Why they are ranked here" (AiFeedback,
//   AIV-P1-126), for members other than interviewers, which the artboard does not draw: awaiting the owner's or
//   designer's approval.

/** Simple mode's figures (AIV-P1-264): the candidate's ranking row, null when the ranking does not list them, and every row. */
type GlanceData = { row: CandidateRow | null; rows: CandidateRow[] };

/** The "On this page" label of each section: Simple mode's headings, then the full detail's. */
const INDEX_LABEL = {
  questions: 'evidenceProfile.simple.ask',
  skills: 'evidenceProfile.simple.skills',
  evidence: 'evidenceProfile.simple.proof',
  detail: 'evidenceProfile.simple.detail',
  needs: 'candidateProfile.index.needs',
  history: 'candidateProfile.index.history',
  notes: 'candidateProfile.index.notes',
  roles: 'candidateProfile.index.roles',
} as const;

export type CandidateProfileView =
  { status: 'loading' } | { status: 'error'; onRetry: () => void } | ({ status: 'ready' } & ProfileData);

export function CandidateProfile({
  view,
  linkCandidates = false,
  retry,
  actions,
  rename,
  resolve,
  target,
  onTargetClosed,
  banner,
  children,
  history,
  notes,
  roles,
  feedback,
  glance = { row: null, rows: [] },
}: {
  view: CandidateProfileView;
  /** Simple mode's summary, "Why", "Where {name} stands" and "Skills" read the job's ranking (AIV-P1-264). */
  glance?: GlanceData;
  /** The server's answer to whether this member may open Candidates (all jobs). */
  linkCandidates?: boolean;
  /** "Try again" on a CV that could not be read or assessed; offered only where the server put a retry on the CV. */
  retry?: CvRetryView | undefined;
  /** The primary action, the interview and Previous / Next (AIV-P1-165 §11, §12). */
  actions?: ProfileActions | undefined;
  /** "Correct name", for the members the server allows it (admins and recruiters, AIV-P1-165 §8). */
  rename?: NameView | undefined;
  /** "Resolve" on an "Also submitted by another applicant" note (AIV-P1-133); the server shows notes only to those who may. */
  resolve?: DuplicateView | undefined;
  /** The element id the address's #fragment names: the competency that holds it is opened (AIV-P1-257). */
  target?: string | undefined;
  /** The competency holding `target` was closed by hand (AIV-P1-257): the page drops the fragment. */
  onTargetClosed?: (() => void) | undefined;
  /** The primary action's preview and its success message, from the feature that owns the action. */
  banner?: ReactNode;
  /** "Interview questions"; absent when the candidate has no result on the approved rubric. */
  children?: ReactNode;
  /** "Interview history and score changes" (AIV-P1-046), newest first; none drawn while it is empty. */
  history?: HistoryView | null | undefined;
  /** "Notes" (AIV-P1-208), the job's team notes on the candidate; absent with no workspace. */
  notes?: ReactNode;
  /** "Across your jobs" (AIV-P1-046): the jobs the member may see that the person applied to. */
  roles?: RolesView | null | undefined;
  /** Feedback on the rank line and the explanation (AIV-P1-126); absent for a member who may not give it. */
  feedback?: ((target: FeedbackTarget) => FeedbackView) | undefined;
}) {
  const t = useTranslations();
  if (view.status !== 'ready')
    return (
      <>
        <PageHeader
          breadcrumb={
            <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2">
              <Link href={'/app/candidates'} className="underline underline-offset-2 hover:text-text">
                {t('shell.nav.candidates')}
              </Link>
            </nav>
          }
          title={t('candidateProfile.title')}
        />
        {view.status === 'loading' ? (
          <Card loading loadingLabel={t('candidateProfile.loading')} />
        ) : (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-text">
            {t('candidateProfile.error')}
            <Button size="compact" onClick={view.onRetry}>
              {t('access.retry')}
            </Button>
          </div>
        )}
      </>
    );
  const name = view.fileName ?? view.name ?? t('ranking.unnamed');
  const score = glance.row?.score ?? null;
  return (
    // An empty success banner is a live region waiting for its words: taken out of the flow, it adds no gap above the
    // Fit card, as the artboard spaces it (AIV-P1-172), and is still in place to announce them.
    <>
      <PageHeader
        breadcrumb={
          <nav aria-label={t('jobHeader.breadcrumb')} className="flex flex-wrap gap-1.5 text-meta text-text-2">
            {linkCandidates ? (
              <Link href="/app/candidates" className="underline underline-offset-2 hover:text-text">
                {t('shell.nav.candidates')}
              </Link>
            ) : (
              <span>{t('shell.nav.candidates')}</span>
            )}
            <span aria-hidden="true">{'/'}</span>
            <span aria-current="page">{name}</span>
            <span aria-hidden="true">{'·'}</span>
            {/* jobPageHref builds the path from the job id, which typed routes cannot check. */}
            <Link
              href={jobPageHref(view.jobId, 'candidates') as Route}
              className="underline underline-offset-2 hover:text-text"
            >
              {t('candidateProfile.backToRanking', { job: view.jobTitle })}
            </Link>
          </nav>
        }
        title={name}
        description={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span>{[view.jobTitle, view.client, t(`ranking.stages.${view.stage}`)].filter(Boolean).join(' · ')}</span>
            {rename && <CorrectName view={rename} />}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {score && <CompareLink rows={glance.rows} personId={glance.row?.personId ?? ''} jobId={view.jobId} />}
            {actions && <Actions actions={actions} />}
          </div>
        }
      />
      <div className="flex flex-col gap-6 [&>output:empty]:absolute">
        <nav aria-label={t('candidateProfile.index.label')}>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta">
            {SECTIONS.filter(
              (section) =>
                section === 'detail' ||
                (section === 'skills' && Boolean(score?.skills.length)) ||
                (section === 'needs' && view.needs.length > 0) ||
                (section === 'evidence' && (view.competencies.length > 0 || view.notes.length > 0)) ||
                (section === 'questions' && Boolean(children)) ||
                (section === 'history' && Boolean(history?.length)) ||
                (section === 'notes' && Boolean(notes)) ||
                (section === 'roles' && Boolean(roles?.jobs.length)),
            ).map((section) => (
              <li key={section}>
                <a
                  href={`#${section}`}
                  className="rounded-xs text-text underline underline-offset-2"
                  // The heading takes focus, so the next Tab and a screen reader start from the section (WCAG 2.4.3).
                  onClick={() => document.getElementById(section)?.focus()}
                >
                  {t(INDEX_LABEL[section])}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {rename && <SuccessBanner>{rename.done && t('candidateProfile.name.done')}</SuccessBanner>}
        {banner}
        <GlanceSummary
          row={glance.row}
          rows={glance.rows}
          name={name}
          cvFacts={view.cvFacts}
          actions={
            actions && (
              <GlanceActions
                invite={actions.invite}
                shortlist={actions.shortlist}
                requestEvidence={actions.requestEvidence}
                focusRequestEvidence={actions.focusRequestEvidence}
                nothingBacked={score?.backedScore === 0}
              />
            )
          }
        />
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            {score && <GlanceWhy skills={score.skills} />}
            {score && glance.row && <WhereTheyStand rows={glance.rows} personId={glance.row.personId} name={name} />}
            {children}
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            {score && score.skills.length > 0 && <SkillBars skills={score.skills} />}
            {(view.competencies.length > 0 || view.notes.length > 0) && (
              <EvidenceCards
                cards={view.competencies}
                notes={view.notes}
                resolve={resolve}
                target={target}
                onTargetClosed={onTargetClosed}
              />
            )}
          </div>
        </div>
        <section aria-labelledby="detail" className="flex flex-col gap-6 border-t border-border pt-6">
          <h2 id="detail" tabIndex={-1} className="scroll-mt-6 font-display text-title text-text">
            {t('evidenceProfile.simple.detail')}
          </h2>
          <Card>
            <div className="flex flex-wrap items-start gap-x-10 gap-y-6">
              <section className="flex min-w-0 flex-[1_1_280px] flex-col gap-2.5">
                <h2 id="fit" tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
                  {t('candidateProfile.fitTitle', { job: view.jobTitle })}
                </h2>
                <FitBlock fit={view.fit} cv={view.cv} name={name} retry={retry} />
                {feedback && view.resultId && (
                  <AiFeedback view={feedback({ subjectKind: 'ranking', subjectId: view.resultId })} />
                )}
              </section>
              {view.fit.status === 'scored' && (
                <section className="flex min-w-0 flex-[2_1_420px] flex-col gap-2">
                  <h3 className="text-card text-text">{t('candidateProfile.whyTitle')}</h3>
                  <RankingWhy
                    explanation={view.explanation}
                    onCards={new Set(view.competencies.flatMap((card) => card.items.map((item) => item.id)))}
                  />
                  {feedback && view.resultId && view.explanation && view.explanation.statements.length > 0 && (
                    <AiFeedback view={feedback({ subjectKind: 'explanation', subjectId: view.resultId })} />
                  )}
                </section>
              )}
            </div>
          </Card>
          {view.uncitedLinkCount > 0 && (
            <p className="flex max-w-[72ch] items-start gap-2 text-body text-text">
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="mt-1 size-3.5 shrink-0"
                fill="none"
                stroke="currentColor"
              >
                <path strokeWidth="1.75" d="M8 7v4.5M8 4.5v.25M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0" />
              </svg>
              {t('candidateProfile.uncited', { count: view.uncitedLinkCount })}
            </p>
          )}
          {view.needs.length > 0 && <AgainstNeed rows={view.needs} />}
          {view.listedProfiles.length > 0 && (
            <ListedProfiles claims={view.listedProfiles} onRequestEvidence={actions?.requestEvidence ?? null} />
          )}
          {history && history.length > 0 && (
            <ScoreHistory steps={history} title={t('candidateProfile.history.title')} headingId="history" />
          )}
          {notes}
          {roles && roles.jobs.length > 0 && <AcrossJobs roles={roles} />}
        </section>
      </div>
    </>
  );
}

/** "Previous candidate" or "Next candidate": at either end of the ranking it stays in place, disabled. */
function Neighbour({ href, label }: { href: string | null; label: string }) {
  return href ? (
    // profileHref builds the path from opaque ids, which typed routes cannot check.
    <Link href={href as Route} className={buttonClassName('secondary', 'compact')}>
      {label}
    </Link>
  ) : (
    <Button size="compact" disabled>
      {label}
    </Button>
  );
}

/** The header's actions: Previous / Next in the ranking's order, and the interview. */
function Actions({ actions }: { actions: ProfileActions }) {
  const t = useTranslations();
  const { interview, previous, next } = actions;
  return (
    <>
      <Neighbour href={previous} label={t('candidateProfile.previous')} />
      <Neighbour href={next} label={t('candidateProfile.next')} />
      {interview?.kind === 'start' && (
        <Button disabled={interview.pending} onClick={interview.onStart}>
          {t('interviews.start')}
        </Button>
      )}
      {interview?.kind === 'open' && (
        <Link href={interview.href as Route} className={buttonClassName('secondary')}>
          {t('interviews.openScorecard')}
        </Link>
      )}
    </>
  );
}

function FitBlock({
  fit,
  cv,
  name,
  retry,
}: {
  fit: Fit;
  cv: CvView | null;
  name: string;
  retry: CvRetryView | undefined;
}) {
  const t = useTranslations();
  if (fit.status === 'awaiting_rubric')
    return (
      <>
        <p className="text-body text-text-2">{t('candidateProfile.awaitingRubric')}</p>
        {cv && cv.state !== 'afterApproval' && <CvStatusLine cv={cv} name={name} retry={retry} />}
      </>
    );
  if (fit.status === 'not_scored' && cv) return <CvStatusLine cv={cv} name={name} retry={retry} />;
  if (fit.status === 'not_scored')
    return (
      <p className="flex flex-wrap items-center gap-2 text-body text-text">
        {t('ranking.notScored')}
        <ValueBasis basis="not-available" label={t('ranking.notYetAvailable')} />
      </p>
    );
  // "68 of 100 backed by evidence · up to 84 if their two open claims hold · at the needed level on 4 of 6 competencies · rank 1 of 64"
  const line = (backed: number, upTo?: number) =>
    [
      t('score.backed', { backed }),
      upTo !== undefined && t('candidateProfile.upTo', { upTo, claims: fit.openClaims }),
      t('candidateProfile.meetsNeed', { meets: fit.meetsNeed, count: fit.competencyCount }),
      t('candidateProfile.rank', { rank: fit.rank, ranked: fit.ranked }),
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <>
      {/* SAFETY: a status orders attention only; it is the ranking row's own line, never a verdict (AGENTS.md 1.5). */}
      {fit.glance && (
        <p>
          <StatusBadge
            status={fit.glance.status}
            label={t(`ranking.glance.${fit.glance.key}`, { meets: fit.glance.meets, count: fit.glance.count })}
          />
        </p>
      )}
      <div className="flex items-start gap-3.5">
        {/* The line beside the bar says the number again, with its meaning, so this one is for the eye only. */}
        {/* Drawn only for values ScoreWithUncertainty accepts, so no number ever stands beside "Score unavailable". */}
        {fit.backedScore >= 0 && fit.backedScore <= fit.upperBound && fit.upperBound <= 100 && (
          <span aria-hidden="true" className="font-display text-title tracking-tight text-text tabular-nums">
            {fit.backedScore}
          </span>
        )}
        <span className="min-w-0 flex-1 pt-2">
          <ScoreWithUncertainty
            backed={fit.backedScore}
            upTo={fit.upperBound}
            backedLabel={(backed) => line(backed)}
            captionLabel={line}
            upToLabel={(upTo) => t('score.upToCompact', { upTo })}
            unavailableLabel={t('score.unavailable')}
          />
        </span>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-meta text-text-2">
        <ValueBasis basis="observed" label={t('ranking.observed')} />
        {t('ranking.basis')}
      </p>
    </>
  );
}

/** "Why they are ranked here" (AIV-P1-033): each statement with its cited words; an item on `onCards` links to its card. */
export function RankingWhy({
  explanation,
  onCards,
}: {
  explanation: ProfileData['explanation'];
  onCards: ReadonlySet<string>;
}) {
  const t = useTranslations('candidateProfile');
  if (!explanation || explanation.statements.length === 0)
    return <p className="text-body text-text-2">{t('noExplanation')}</p>;
  return (
    <>
      <ul className="flex list-disc flex-col gap-1.5 ps-4.5 text-body text-text">
        {explanation.statements.map((statement, i) => (
          // The model may repeat a sentence, and statements are never reordered.
          <li key={`${i}:${statement.text}`}>
            {statement.text}
            {/* A citation with no item is the snapshot's own figures, which the statement already states. */}
            {statement.citations.map(({ itemId, label, quote }) => {
              if (!itemId) return null;
              const mark = (
                <EvidenceHighlight
                  text={quote}
                  citations={[{ start: 0, end: quote.length, sourceId: itemId }]}
                  markLabel={t('markLabel')}
                />
              );
              return (
                <span key={itemId + quote} className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  {/* A plain in-page link: the browser scrolls to the item's card and moves the keyboard's place there. */}
                  {onCards.has(itemId) ? (
                    <a href={`#${evidenceAnchor(itemId)}`} className="rounded-xs">
                      {mark}
                    </a>
                  ) : (
                    <span>{mark}</span>
                  )}
                  <span className="text-meta text-text-2">{t('source', { label })}</span>
                </span>
              );
            })}
          </li>
        ))}
      </ul>
      {explanation.source === 'template' && <p className="text-meta text-text-2">{t('withoutAi')}</p>}
    </>
  );
}
