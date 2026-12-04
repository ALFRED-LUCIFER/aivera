// A candidate's score history for one job (AIV-P1-046), read back from the `score.changed` audit entries: every stored
// result writes one ("Evidence assessed"), and an applied interview writes one per rating (AIV-P1-117). Pure.
import { STRENGTHS, type Strength } from '@credalent/evidence';

/** A `score.changed` entry as the audit log holds it: ids, enum values and numbers, and the person's note. */
export type ScoreEntry = {
  occurredAt: Date;
  /** The member who made the change; null for Credalent itself (the worker). */
  actorId: string | null;
  note: string | null;
  before: Record<string, string | number | boolean | null> | null;
  after: Record<string, string | number | boolean | null> | null;
};

/** One rated competency of an interview step: its strength before and after, and the person's reason. */
export type HistoryChange = { competencyId: string; from: Strength | null; to: Strength | null; note: string | null };

/**
 * "Evidence assessed" (`from` null on the first) or one submitted interview, with the backed score before and after.
 * `cause` is why the worker assessed (`ScoreCause`, AIV-P1-172): `evidence`, `contradiction` or `rubric`; null on an
 * entry from before causes were recorded, or a member's own assessment. `count` is how many consecutive re-assessments
 * that changed nothing a person sees this step stands for (AIV-P1-221); 1 otherwise.
 */
export type HistoryStep =
  | {
      kind: 'assessed';
      at: Date;
      actorId: string | null;
      from: number | null;
      to: number;
      cause: 'evidence' | 'contradiction' | 'rubric' | null;
      count: number;
    }
  | {
      kind: 'interview';
      at: Date;
      actorId: string | null;
      interviewId: string;
      from: number;
      to: number;
      changes: HistoryChange[];
    };

const strength = (v: unknown): Strength | null => STRENGTHS.find((s) => s === v) ?? null;
const CAUSES = ['evidence', 'contradiction', 'rubric'] as const;
const score = (v: unknown): number | null => (typeof v === 'number' ? v : null);
// The audited summary (`summarise()`: rubric version, scores, confidence, every proven level) without what tells two
// stored results apart but no person sees: the result id and why it was assessed.
const UNSEEN = new Set(['resultId', 'cause', 'causeId']);
const seen = (summary: NonNullable<ScoreEntry['after']>) =>
  JSON.stringify(
    Object.entries(summary)
      .filter(([k]) => !UNSEEN.has(k))
      .toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );

/**
 * The steps, newest first, from the entries (oldest first) whose stored result is one of `resultIds`, the job's results
 * of this candidate: another job's entries about the same person are left out. One apply's entries share the interview
 * and the results before and after, so they make one step. A run of re-assessments in a row, by the same actor for the
 * same cause, that each changed nothing in the summary (a new citation at the same level) is one step, the newest,
 * with their count: the audit log and the stored results keep every one (AGENTS.md 3.6).
 */
export function scoreHistory(resultIds: ReadonlySet<string>, entries: readonly ScoreEntry[]): HistoryStep[] {
  const steps: HistoryStep[] = [];
  const applies = new Map<string, Extract<HistoryStep, { kind: 'interview' }>>();
  // The last step, when it is a re-assessment that changed nothing: the next such one folds into it.
  let unchanged: Extract<HistoryStep, { kind: 'assessed' }> | null = null;
  for (const { occurredAt: at, actorId, note, before, after } of entries) {
    const to = score(after?.['backedScore']);
    if (!after || to === null || !resultIds.has(String(after['resultId']))) continue;
    const from = score(before?.['backedScore']);
    const interviewId = after['interviewId'];
    if (typeof interviewId !== 'string') {
      const cause = CAUSES.find((c) => c === after['cause']) ?? null;
      const same = before !== null && seen(before) === seen(after);
      // Same actor too: the Audit trail names who made each line ("by you", "by Credalent").
      if (same && unchanged && unchanged.cause === cause && unchanged.actorId === actorId) {
        unchanged.at = at;
        unchanged.count++;
        continue;
      }
      const step: Extract<HistoryStep, { kind: 'assessed' }> = {
        kind: 'assessed',
        at,
        actorId,
        from,
        to,
        cause,
        count: 1,
      };
      steps.push(step);
      unchanged = same ? step : null;
      continue;
    }
    unchanged = null;
    const key = [interviewId, before?.['resultId'], after['resultId'], actorId].join(':');
    let step = applies.get(key);
    if (!step) {
      step = { kind: 'interview', at, actorId, interviewId, from: from ?? to, to, changes: [] };
      applies.set(key, step);
      steps.push(step);
    }
    step.changes.push({
      competencyId: String(after['competencyId']),
      from: strength(before?.['strength']),
      to: strength(after['strength']),
      note,
    });
  }
  return steps.toReversed();
}
