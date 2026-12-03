'use client';

import { useTranslations } from '@credalent/i18n/react';
import { clock, lowersEvidence, SUMMARY_MAX_CHARS, TRANSCRIPT_RETENTION_DAYS } from '@credalent/interviews';
import {
  Button,
  Card,
  Checkbox,
  EvidenceHighlight,
  FilePicker,
  Label,
  PreviewBanner,
  RadioGroup,
  SuccessBanner,
  Textarea,
} from '@credalent/ui';
import { AiFeedback, proposalSubjectId, type FeedbackTarget, type FeedbackView } from '@/features/ai-feedback';
import type { SummaryErrorKey, SummaryPanel, SummaryProposal } from '../domain/summary.ts';

// AIV-P1-115, AIV-P2-097: the "Meeting summary" panel at the foot of the interview scorecard's left column. A pasted
// summary or an uploaded call transcript fills the scorecard draft, which the interviewer edits and submits: the one
// path that scores an interview. The panel has no artboard (the tickets list it); the proposals sit in the shared
// preview-confirm card. Deviations, each for the ticket, a rule or the shared components:
// - the box, its count, its note, the upload and "Analyse summary" are drawn from the scorecard's own note field (Label,
//   Textarea, meta text) and the shared FilePicker: there is no artboard to port;
// - "Analyse summary" is a default button, not a primary one: the page's primary button is "Submit scorecard", and
//   while the preview card is open its "Fill the scorecard" is, with "Submit scorecard" a default button (one primary
//   button per view, DESIGN.md);
// - each competency has an include checkbox: one that lowers the evidence, or that the interviewer already rated, starts
//   unticked with a note saying so (AIV-P1-138, AIV-P2-097);
// - the quoted excerpt is highlighted only for a competency the summary covers: the highlighter marks the words a
//   rating cites, and "not covered" cites none (AGENTS.md 4, DESIGN.md);
// - Escape does not decline, anywhere in the card: declining discards the proposals for good, so it takes the
//   "Decline" button (the shared card cancels on Escape, which suits a preview that can simply be opened again);
// - "Analysing the summary…", "Waiting for tomorrow's AI allowance…", "The summary could not be analysed…" and
//   "Unusual content in this summary" are the ticket's states;
// - "Helpful", "Not helpful" and "Correct…" under each covered proposal (AiFeedback, AIV-P1-126), for members other
//   than interviewers: awaiting the owner's or designer's approval.
// - AIV-P2-099: "Who is the candidate in this transcript?" (the shared RadioGroup) and "Keep the transcript" (a default
//   button) show under the upload once a timed transcript with speakers is read; the ticket names no artboard for it;
// - AIV-P2-101: a stored transcript's excerpt starts with its time ("14:17 ·"), and a finding dropped by its line's role
//   reads "Answer led by the interviewer · not counted" or "Unclear in the transcript"; "To verify", "Check against the
//   CV" and "Request evidence" on an unclear finding are not built yet (issue #756).

export type MeetingSummaryView = {
  panel: SummaryPanel;
  text: string;
  error: SummaryErrorKey | null;
  busy: boolean;
  included: string[];
  rated: ReadonlySet<string>;
  onText: (text: string) => void;
  onFile: (file: File) => void;
  /** The uploaded transcript's speaker labels (AIV-P2-099); empty with none waiting. */
  speakers: string[];
  candidate: string | null;
  /** The transcript was kept by speaker. */
  kept: boolean;
  onCandidate: (speaker: string) => void;
  onKeep: () => void;
  onAnalyse: () => void;
  onInclude: (competencyId: string, on: boolean) => void;
  onFill: () => Promise<void>;
  onDecline: () => void;
  /** Feedback on each proposal (AIV-P1-126); absent for a member who may not give it. */
  feedback?: ((target: FeedbackTarget) => FeedbackView) | undefined;
};

export function MeetingSummary({ view }: { view: MeetingSummaryView }) {
  const t = useTranslations();
  const { summary } = view.panel;
  const status = summary?.status;
  const waitingOnWorker = status === 'analysing' || status === 'waiting';
  return (
    <Card>
      <section aria-labelledby="meeting-summary-title" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 id="meeting-summary-title" className="font-display text-section text-text">
            {t('interviewSummary.title')}
          </h2>
          <p className="max-w-[72ch] text-body text-text-2">{t('interviewSummary.intro')}</p>
        </div>
        {/* Stays mounted so a change of its text is announced. */}
        <output className="text-body text-text">
          {status === 'analysing' ||
          status === 'waiting' ||
          status === 'failed' ||
          status === 'refused' ||
          status === 'declined'
            ? t(`interviewSummary.${status}`)
            : ''}
        </output>
        <SuccessBanner>
          {status === 'filled' || status === 'applied' ? t(`interviewSummary.${status}`) : undefined}
        </SuccessBanner>
        <SuccessBanner>
          {view.kept ? t('interviewSummary.kept', { days: TRANSCRIPT_RETENTION_DAYS }) : undefined}
        </SuccessBanner>
        {summary?.unusual && status !== 'failed' && status !== 'refused' && (
          <p className="text-meta font-semibold text-text">{t('interviewSummary.unusual')}</p>
        )}
        {view.error && (
          <p role="alert" className="text-body text-err-text">
            {t(`interviewSummary.errors.${view.error}`)}
          </p>
        )}
        {status === 'proposed' && summary ? (
          <Proposals view={view} proposals={summary.proposals} />
        ) : (
          !waitingOnWorker && <SummaryBox view={view} />
        )}
      </section>
    </Card>
  );
}

function SummaryBox({ view }: { view: MeetingSummaryView }) {
  const t = useTranslations();
  const over = view.text.trim().length > SUMMARY_MAX_CHARS;
  return (
    <div className="flex flex-col gap-2">
      <FilePicker
        label={t('interviewSummary.upload')}
        hint={t('interviewSummary.uploadHint')}
        accept=".txt,.vtt,.docx,text/plain,text/vtt,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        disabled={view.busy}
        onSelect={([file]) => file && view.onFile(file)}
      />
      {view.speakers.length > 0 && (
        <div className="flex flex-col gap-2">
          <RadioGroup
            legend={t('interviewSummary.whoIsCandidate')}
            name="transcript-candidate"
            options={view.speakers.map((speaker) => ({ value: speaker, label: speaker }))}
            value={view.candidate ?? ''}
            onValueChange={view.onCandidate}
            disabled={view.busy}
            aria-describedby="transcript-keep-note"
          />
          <p id="transcript-keep-note" className="text-meta text-text-2">
            {t('interviewSummary.keepNote', { days: TRANSCRIPT_RETENTION_DAYS })}
          </p>
          <div>
            <Button disabled={view.busy || !view.candidate} onClick={view.onKeep}>
              {t('interviewSummary.keep')}
            </Button>
          </div>
        </div>
      )}
      <Label htmlFor="meeting-summary-text">{t('interviewSummary.label')}</Label>
      <Textarea
        id="meeting-summary-text"
        rows={8}
        value={view.text}
        aria-describedby="meeting-summary-count meeting-summary-note"
        aria-invalid={over || undefined}
        onChange={(event) => view.onText(event.target.value)}
      />
      <p id="meeting-summary-count" className="text-meta text-text-2 tabular-nums">
        {t('interviewSummary.count', { count: view.text.trim().length, max: SUMMARY_MAX_CHARS })}
      </p>
      <p id="meeting-summary-note" className="text-meta text-text-2">
        {t('interviewSummary.redacted')}
      </p>
      <div>
        <Button disabled={view.busy} onClick={view.onAnalyse}>
          {t('interviewSummary.analyse')}
        </Button>
      </div>
    </div>
  );
}

function Proposals({ view, proposals }: { view: MeetingSummaryView; proposals: SummaryProposal[] }) {
  const t = useTranslations();
  const count = view.included.length;
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- takes no input: it only keeps Escape from the card, where it would decline
    <div
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') event.preventDefault();
      }}
    >
      <PreviewBanner
        title={t('interviewSummary.fillTitle')}
        consequence={t('interviewSummary.fillConsequence')}
        confirmLabel={t('interviewSummary.fill')}
        pendingLabel={t('interviewSummary.filling')}
        confirmDisabled={count === 0 || view.busy}
        cancelLabel={t('interviewSummary.decline')}
        footer={t('interviewSummary.footer')}
        errorMessage={t('interviewSummary.notFilled')}
        onConfirm={view.onFill}
        onCancel={view.onDecline}
      >
        <ul className="flex flex-col gap-4">
          {proposals.map((proposal) => (
            <li key={proposal.competencyId} className="flex flex-col gap-2">
              <Proposal view={view} proposal={proposal} />
            </li>
          ))}
        </ul>
        {count === 0 && <p className="mt-4 text-text-2">{t('interviewSummary.nothingIncluded')}</p>}
      </PreviewBanner>
    </div>
  );
}

function Proposal({ view, proposal }: { view: MeetingSummaryView; proposal: SummaryProposal }) {
  const t = useTranslations();
  const { competencyId, name, finding, excerpt, atMs, note } = proposal;
  if (finding === 'not_mentioned' || !excerpt)
    return <span>{t(note ? `interviewSummary.notes.${note}` : 'interviewSummary.notCovered', { name })}</span>;
  const lowers = lowersEvidence(finding);
  const rated = view.rated.has(competencyId);
  const noteId = `summary-note-${competencyId}`;
  const summaryId = view.panel.summary?.summaryId;
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold">
        {t('interviewSummary.rating', { name, rating: t(`scorecard.ratings.${finding}`) })}
      </span>
      <q className="text-body text-text">
        {atMs !== null && <span className="tabular-nums">{`${clock(atMs)} · `}</span>}
        <EvidenceHighlight
          text={excerpt}
          citations={[{ start: 0, end: excerpt.length, sourceId: competencyId }]}
          markLabel={t('candidateProfile.markLabel')}
        />
      </q>
      {(lowers || rated) && (
        <span id={noteId} className="text-meta text-text">
          {[lowers && t('interviewSummary.lowers'), rated && t('interviewSummary.alreadyRated')]
            .filter(Boolean)
            .join(' ')}
        </span>
      )}
      <Checkbox
        label={t('interviewSummary.include')}
        aria-label={`${t('interviewSummary.include')}: ${name}`}
        aria-describedby={lowers || rated ? noteId : undefined}
        checked={view.included.includes(competencyId)}
        disabled={view.busy}
        onChange={(event) => view.onInclude(competencyId, event.target.checked)}
      />
      {view.feedback && summaryId && (
        <AiFeedback
          view={view.feedback({
            subjectKind: 'proposed_change',
            subjectId: proposalSubjectId(summaryId, competencyId),
          })}
        />
      )}
    </div>
  );
}
