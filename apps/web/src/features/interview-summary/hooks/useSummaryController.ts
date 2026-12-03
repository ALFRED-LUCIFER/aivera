import { summaryTextSchema, type ScorecardDraft } from '@credalent/interviews';
import { useEffect, useState } from 'react';
import { errorKey, includedByDefault, type SummaryErrorKey, type SummaryPanel } from '../domain/summary.ts';
import { speakersOf, toTranscriptLines, type Cue } from '../domain/transcript.ts';
import { readTranscript } from '../services/readTranscript.ts';
import {
  declineSummary,
  fillScorecard,
  keepTranscript,
  refreshSummary,
  submitSummary,
} from '../services/summaryActions.ts';

/** How often the page asks whether the worker has finished analysing. */
const POLL_MS = 3000;

/** What the person has ticked for one proposal set; it starts again when another set arrives. */
type Decision = { of: string; included: string[] };

/** What is rated: the form's ratings, and the server's ids, which a recruiter, who never gets the draft, needs. */
const ratedIn = (panel: SummaryPanel, form: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...form, ...(panel.summary?.rated ?? [])]);

const decisionFor = (panel: SummaryPanel, rated: ReadonlySet<string>): Decision => ({
  of: `${panel.summary?.summaryId}:${panel.summary?.status}`,
  included: includedByDefault(panel.summary?.proposals ?? [], rated),
});

/**
 * The meeting-summary panel (AIV-P1-115, AIV-P2-097): paste or upload a transcript and analyse, then tick and fill the
 * scorecard draft, or decline. The worker analyses, so while a summary is `analysing` the panel asks the server again
 * every few seconds. Nothing here changes a score: `onFill` writes the draft and hands it to the scorecard form
 * (`onFilled`), which the interviewer edits and submits.
 */
// shortcut: polling, not a push: one small server action every 3 s while analysing, which a model call makes a few
// seconds long; move to a stream if the pilot shows many open pages waiting.
export function useSummaryController(
  initial: SummaryPanel,
  scorecard: { rated: ReadonlySet<string>; onFilled: (draft: ScorecardDraft, competencyIds: string[]) => void },
) {
  const [panel, setPanel] = useState(initial);
  const [text, setText] = useState('');
  const [error, setError] = useState<SummaryErrorKey | null>(null);
  const [busy, setBusy] = useState(false);
  // A timed transcript waiting for its candidate's speaker (AIV-P2-099); the labels never leave the browser.
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const [decision, setDecision] = useState(() => decisionFor(initial, ratedIn(initial, scorecard.rated)));
  // Another proposal set (or its decision) arrived: start from its defaults, not the last set's ticks.
  const rated = ratedIn(panel, scorecard.rated);
  const fresh = decisionFor(panel, rated);
  if (decision.of !== fresh.of) setDecision(fresh);

  const status = panel.summary?.status;
  const { interviewId } = panel;

  useEffect(() => {
    if (status !== 'analysing') return;
    const timer = setInterval(() => {
      // A failed poll is tried again on the next tick; the summary is stored either way.
      void refreshSummary(interviewId).then(
        (outcome) => outcome && 'panel' in outcome && setPanel(outcome.panel),
        () => undefined,
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [status, interviewId]);

  const act = async <T extends { panel: SummaryPanel }>(
    action: () => Promise<T | { error: SummaryErrorKey } | null>,
  ): Promise<T | null> => {
    setBusy(true);
    // A throw would reach the error boundary and take the typed text with it.
    const outcome = await action().catch((): { error: SummaryErrorKey } => ({ error: 'failed' }));
    setBusy(false);
    if (!outcome) return null;
    if ('error' in outcome) {
      setError(outcome.error);
      return null;
    }
    setError(null);
    setPanel(outcome.panel);
    return outcome;
  };

  return {
    panel,
    text,
    error,
    busy,
    included: decision.included,
    /** Competencies the interviewer has rated, from the form and from the panel as last read (AIV-P2-106). */
    rated,
    onText: setText,
    /** The file's speaker labels to choose the candidate from; empty with no timed transcript waiting. */
    speakers: cues ? speakersOf(cues) : [],
    candidate,
    kept,
    onCandidate: setCandidate,
    /**
     * A transcript file read in the browser into the box, in place of what it held; nothing of the file is sent. A
     * timed one with speakers then asks which speaker is the candidate, to keep it by speaker.
     */
    onFile: async (file: File) => {
      const read = await readTranscript(file);
      if ('error' in read) return setError(read.error);
      setError(null);
      setText(read.text);
      setCandidate(null);
      setKept(false);
      setCues(read.cues && speakersOf(read.cues).length > 0 ? read.cues : null);
    },
    /** Stores the transcript's lines by role, only once the candidate's speaker is chosen. */
    onKeep: async () => {
      if (!cues || !candidate) return;
      setBusy(true);
      const outcome = await keepTranscript({ interviewId, lines: toTranscriptLines(cues, candidate) }).catch(
        (): { error: SummaryErrorKey } => ({ error: 'failed' }),
      );
      setBusy(false);
      if ('error' in outcome) return setError(outcome.error);
      setError(null);
      setCues(null);
      setKept(true);
    },
    onAnalyse: async () => {
      const checked = summaryTextSchema.safeParse(text);
      if (!checked.success) return setError(errorKey(checked.error.issues[0]?.message ?? ''));
      if (await act(() => submitSummary({ interviewId, text }))) setText('');
    },
    onInclude: (competencyId: string, on: boolean) =>
      setDecision((current) => ({
        ...current,
        included: on ? [...current.included, competencyId] : current.included.filter((id) => id !== competencyId),
      })),
    /** Rejects when nothing was filled, so the preview card says so and can be confirmed again. */
    onFill: async () => {
      const { summary } = panel;
      if (!summary || decision.included.length === 0) throw new Error('nothing to fill');
      const filled = await act(() =>
        fillScorecard({ interviewId, summaryId: summary.summaryId, competencyIds: decision.included }),
      );
      if (!filled) throw new Error('not filled');
      if (filled.draft) scorecard.onFilled(filled.draft, decision.included);
    },
    onDecline: () =>
      void (panel.summary && act(() => declineSummary({ interviewId, summaryId: panel.summary?.summaryId }))),
  };
}
