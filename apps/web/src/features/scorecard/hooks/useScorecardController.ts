import {
  nothingAssessed,
  unexplained,
  type DraftCompetency,
  type Mark,
  type Rating,
  type Recommendation,
  type ScorecardDraft,
} from '@credalent/interviews';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { unratedCount, type ScorecardData, type SubmitOutcome } from '../domain/scorecard.ts';
import { saveScorecardDraft } from '../services/saveDraft.ts';
import { submitScorecard } from '../services/submitScorecard.ts';

/** How long after the last change the draft saves itself. */
const AUTOSAVE_MS = 1500;

/**
 * The scorecard form (AIV-P2-004): the draft the page read, kept in one object, saved by itself a moment after each
 * change and by "Save and close". "Submit scorecard" (AIV-P2-006) checks that at least one competency is rated or
 * marked as not tested (AIV-P1-165 §12: rate only what was tested), with a note for each rating (AIV-P1-274), saves
 * the draft, then submits it with the preview the person saw: only the submit changes the assessment, and a failed one
 * leaves the saved draft as it was.
 */
// One object in useState, not React Hook Form: the form's rules are the interviews module's pure functions over the
// draft, the same ones the server runs, and React Hook Form is not a dependency of this app (AGENTS.md 4, 6.1).
export function useScorecardController(data: ScorecardData) {
  const router = useRouter();
  const [draft, setDraft] = useState(data.draft);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  // "Submit scorecard" was chosen: from then on the form says what still blocks it.
  const [checked, setChecked] = useState(false);
  const [outcome, setOutcome] = useState<SubmitOutcome | 'submitting' | null>(null);
  // "3 of 7 competencies are not rated. Submit anyway?": the preview id to submit with once confirmed (AIV-P1-172).
  const [unratedAsk, setUnratedAsk] = useState<{ previewId: string | null } | null>(null);
  // The first rated competency with no note when a submit was refused for it: its note takes the focus (AIV-P1-274).
  const [focusNote, setFocusNote] = useState<string | null>(null);
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const save = async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setSaving('saving');
    // A throw would reach the error boundary and take the typed notes with it.
    const saved = await saveScorecardDraft({ interviewId: data.interviewId, draft: latest.current }).catch(() => false);
    setSaving(saved === true ? 'saved' : saved === false ? 'failed' : 'idle');
    // Submitted from another tab, or by a request that answered after it had committed, or cancelled: the form says
    // which, and the page reads the closed interview.
    if (saved === 'submitted' || saved === 'closed') {
      setOutcome(saved === 'submitted' ? 'already' : 'closed');
      router.refresh();
    }
    return saved === true;
  };

  // Leaving by another link within the autosave delay still saves what was typed.
  useEffect(
    () => () => {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      void saveScorecardDraft({ interviewId: data.interviewId, draft: latest.current }).catch(() => false);
    },
    [data.interviewId],
  );

  const change = (next: ScorecardDraft) => {
    latest.current = next;
    setDraft(next);
    setFocusNote(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
  };
  const changeCompetency = (competencyId: string, edit: (competency: DraftCompetency) => DraftCompetency) =>
    change({
      ...latest.current,
      competencies: latest.current.competencies.map((c) => (c.competencyId === competencyId ? edit(c) : c)),
    });

  const blocked = checked && nothingAssessed(draft);
  const noNote = checked ? unexplained(draft) : [];
  return {
    draft,
    saving,
    /** Nothing is rated or marked as not tested, once "Submit scorecard" was chosen. */
    blocked,
    /** Rated competencies with no note, once "Submit scorecard" was chosen. */
    noNote,
    focusNote,
    /** How the last submit ended; `submitting` while it runs. */
    outcome,
    onRate: (competencyId: string, rating: Rating) => changeCompetency(competencyId, (c) => ({ ...c, rating })),
    onNote: (competencyId: string, note: string) => changeCompetency(competencyId, (c) => ({ ...c, note })),
    /** Marks one question; the same mark again clears it. The two marks exclude each other. */
    onMark: (competencyId: string, index: number, mark: Mark) =>
      changeCompetency(competencyId, (c) => ({
        ...c,
        questions: c.questions.map((q, i) => (i === index ? { ...q, mark: q.mark === mark ? null : mark } : q)),
      })),
    onRecommend: (recommendation: Recommendation) => change({ ...latest.current, recommendation }),
    /**
     * The meeting summary filled `competencyIds` (AIV-P2-097): their rating and note from the stored `filled` draft, the
     * form's own questions, marks and unsaved edits kept; then it saves itself as after any change.
     */
    onFilled: (filled: ScorecardDraft, competencyIds: readonly string[]) =>
      change({
        ...latest.current,
        competencies: latest.current.competencies.map((c) => {
          const from = competencyIds.includes(c.competencyId)
            ? filled.competencies.find((f) => f.competencyId === c.competencyId)
            : undefined;
          return from ? { ...c, rating: from.rating, note: from.note } : c;
        }),
      }),
    onSaveAndClose: () => saveAndGo('/app/interviews'),
    /** Saves, then opens `href` (AIV-P1-196): the next page reads the draft, so the last change is in it first. */
    onSaveAndGo: saveAndGo,
    /** "N of M competencies are not rated. Submit anyway?" while it waits for the person; null otherwise. */
    unrated: unratedAsk && { count: unratedCount(draft), of: draft.competencies.length },
    /** "Rate them": back to the form, nothing submitted. */
    onRateThem: () => setUnratedAsk(null),
    /** "Submit anyway": submits with the preview shown when "Submit scorecard" was chosen. */
    onSubmitAnyway: () => submit(unratedAsk?.previewId ?? null, true),
    /** `previewId`: the preview shown for the ratings now, null with none rated (or none shown yet). */
    onSubmit: (previewId: string | null) => submit(previewId, false),
  };

  async function saveAndGo(href: string) {
    // A page that read the draft before this save would autosave its older copy over it, so a change made while the
    // save ran is saved too before leaving.
    for (;;) {
      const sent = latest.current;
      if (!(await save())) return;
      if (latest.current === sent) return router.push(href as Route);
    }
  }

  async function submit(previewId: string | null, unratedConfirmed: boolean) {
    setChecked(true);
    setUnratedAsk(null);
    if (nothingAssessed(latest.current)) return setOutcome(null);
    const [noteless] = unexplained(latest.current);
    if (noteless) {
      setFocusNote(noteless);
      return setOutcome('incomplete');
    }
    // SAFETY: a competency left unrated stays a gap; nothing is submitted until the person confirms that.
    if (!unratedConfirmed && unratedCount(latest.current) > 0) return setUnratedAsk({ previewId });
    setOutcome('submitting');
    // Saved first, in its own transaction: a submit that fails leaves the ratings saved ("try again").
    if (!(await save())) return setOutcome((now) => (now === 'already' || now === 'closed' ? now : null));
    const ended = await submitScorecard({ interviewId: data.interviewId, previewId }).catch(() => 'failed' as const);
    setOutcome(ended);
    // Submitted (or already): the page reads the completed interview; changed: it re-reads the new snapshot to preview.
    if (['updated', 'unchanged', 'already', 'changed'].includes(ended)) router.refresh();
  }
}
