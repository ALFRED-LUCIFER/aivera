// A pack member's card text (AIV-P2-011): strengths, risks, the Round 1 finding and Credalent's recommendation, each
// statement citing the snapshot's facts or an evidence item. Pure: the facts the model reads are written here from the
// member's snapshot, so every level, weight and share it may quote comes from the assessment, never from the model
// (AGENTS.md 1.6, 1.7). The recommendation is advice to a person; nothing here moves a stage (AGENTS.md 1.5).
import type { CompetencyResult } from '@credalent/assessment';
import type { EvidenceItemView } from '@credalent/evidence';
import { z } from 'zod';

/** The id of the facts source among the sources the model reads; evidence items use their own ids. */
export const FACTS_ID = 'facts';

/**
 * What a statement rests on: the snapshot's facts (`itemId` null) or an evidence item, with the exact words quoted.
 * `claim` marks the candidate's own words (a CV), which back nothing (AGENTS.md 1.6).
 */
const citation = z.strictObject({
  itemId: z.uuid().nullable(),
  label: z.string(),
  quote: z.string(),
  claim: z.boolean(),
});
const statement = z.strictObject({ text: z.string().min(1), citations: z.array(citation).min(1) });

/** As stored in `decisions.member_summary.summary`, parsed again on every read. */
export const memberSummary = z.strictObject({
  strengths: z.array(statement),
  risks: z.array(statement),
  round1: statement.nullable(),
  recommendation: z.strictObject({
    action: z.enum(['advance', 'hold']),
    focus: z.string().min(1).nullable(),
    citations: z.array(citation).min(1),
  }),
});
export type MemberSummary = z.infer<typeof memberSummary>;
export type CitedStatement = z.infer<typeof statement>;

/** `ready` with its text, or `unavailable`: no usable answer, so the card shows the assessment's own strengths. */
export const SUMMARY_STATUSES = ['ready', 'unavailable'] as const;

/** One member's summary, written once by the worker (the app role may not change or delete it). */
export type StoredMemberSummary = {
  workspaceId: string;
  packId: string;
  candidateId: string;
  status: (typeof SUMMARY_STATUSES)[number];
  /** The prompt the text came from; null when no model answered. */
  promptVersion: string | null;
  summary: MemberSummary | null;
  createdAt: Date;
};

/** One piece of text the model may cite: the facts, or one evidence item's excerpt. */
export type SummarySource = {
  id: string;
  label: string;
  kind: 'cv' | 'repo' | 'document' | 'reference' | 'interview';
  text: string;
};

// The kinds the AI client's citation contract knows, for each evidence source kind (as the assessment module maps them).
const KIND: Record<EvidenceItemView['source']['kind'], SummarySource['kind']> = {
  cv: 'cv',
  repository: 'repo',
  document: 'document',
  shipped_product: 'document',
  reference_call: 'reference',
  portal_submission: 'document',
  interview_note: 'interview',
};

// shortcut: at most 8 excerpts of work, the heaviest competencies' first, and the 3 latest interview notes go to the
// model, to bound the prompt; raise them if a pilot card leaves a heavy competency's evidence out.
const MAX_WORK = 8;
const MAX_NOTES = 3;
const isNote = (item: EvidenceItemView) => item.source.kind === 'interview_note';

/** At least this share of the weight met at a proven level, with no mandatory gap, is a recommendation to advance. */
export const ADVANCE_SHARE = 50;

type Need = Pick<CompetencyResult, 'weightPercent' | 'levelNeeded' | 'proven' | 'mandatory'>;
// The job needs level 1 at least, so a competency that meets it has proven work.
const meetsNeed = (c: Need) => c.proven.level >= c.levelNeeded;
const share = (competencies: readonly Need[]) =>
  competencies.filter(meetsNeed).reduce((sum, c) => sum + c.weightPercent, 0);
/** Mandatory competencies proven below the level the job needs: evidence to ask for, never a reason to reject. */
const mandatoryGaps = <C extends Need>(competencies: readonly C[]) =>
  competencies.filter((c) => c.mandatory && !meetsNeed(c));

/**
 * Credalent's recommendation, decided here from the snapshot, not by the model: advance when the work meets the need on
 * at least `ADVANCE_SHARE`% of the weight and on every mandatory competency (AIV-P1-270, owner decision of 5 Dec 2026:
 * the assessment's `missingCritical` test), otherwise
 * hold while the gaps are closed. Never a rejection (AGENTS.md 1.6).
 */
export const recommendedAction = (competencies: readonly Need[]): 'advance' | 'hold' =>
  share(competencies) >= ADVANCE_SHARE && mandatoryGaps(competencies).length === 0 ? 'advance' : 'hold';

type Competency = Pick<
  CompetencyResult,
  'competencyId' | 'weightPercent' | 'levelNeeded' | 'proven' | 'claimedLevel' | 'mandatory'
> & {
  claimItemIds: readonly string[];
};

/**
 * The facts source and the excerpts for one member, from their snapshot's competencies, the rubric's names by id and
 * the candidate's evidence for the job. The facts give, heaviest first, each competency's weight, the level the job
 * needs and what shows it (independently checked work, submitted work, the Round 1 interview alone, a claim, or nothing
 * yet, or a level on record whose item is gone), and the share of the weight the work meets the need on and, apart, the
 * shares the interview alone and levels on record meet it on: together, the share the recommendation follows
 * (AIV-P2-093). Each line says when its competency is mandatory, and the first line names the mandatory ones short of
 * the need, heaviest first (AIV-P1-270): with one, the recommendation is to hold, and its focus names one of them.
 */
export function sourcesOf(
  competencies: readonly Competency[],
  names: ReadonlyMap<string, string>,
  evidence: readonly EvidenceItemView[],
): SummarySource[] {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const heaviest = competencies.toSorted((a, b) => b.weightPercent - a.weightPercent);
  const allNotes = evidence.filter(isNote);
  const notesOn = (c: Competency) =>
    allNotes.filter((note) => note.competencies.some((l) => l.competencyId === c.competencyId));
  // A proven id may be an interview's (AIV-P1-117), not an item, or an interview note: neither is inspected work.
  const workOf = (c: Competency) =>
    c.proven.itemIds.flatMap((id) => byId.get(id) ?? []).filter((item) => !isNote(item));
  const unworked = heaviest.filter((c) => c.proven.level > 0 && workOf(c).length === 0);
  // Only a level with Round 1 notes on it is the interview's; one whose item is gone (deleted, merged) is neither.
  const interviewOnly = unworked.filter((c) => notesOn(c).length > 0);
  const byWork = share(heaviest) - share(unworked);
  const byInterview = share(interviewOnly);
  const onRecord = share(unworked) - byInterview;
  // Every share apart, and the total `recommendedAction` decides on, so the facts and the card's action agree.
  const apart = [
    ...(byInterview > 0 ? [`the Round 1 interview alone meets it on another ${byInterview}%`] : []),
    ...(onRecord > 0 ? [`levels on record with no inspected work available meet it on another ${onRecord}%`] : []),
  ];
  const gaps = mandatoryGaps(heaviest).map((c) => names.get(c.competencyId) ?? 'An unnamed competency');
  const lines = [
    `Work meets the need on competencies holding ${byWork}% of the weight${apart.length > 0 ? `; ${apart.join('; ')}, so the need is met on ${share(heaviest)}% in all` : ''}.${gaps.length > 0 ? ` A mandatory competency is short of the need: ${gaps.join(', ')}.` : ''}`,
    ...heaviest.map((c) => {
      const head = `${names.get(c.competencyId) ?? 'An unnamed competency'}, ${c.mandatory ? 'mandatory, ' : ''}${c.weightPercent}% of the weight, needs level ${c.levelNeeded}: `;
      if (c.proven.level > 0) {
        const work = workOf(c);
        const level = `level ${c.proven.level}, ${meetsNeed(c) ? 'which meets the need' : 'short of the need'}`;
        const claims = c.claimedLevel > c.proven.level ? `; claims would take it to level ${c.claimedLevel}` : '';
        // AGENTS.md 1.6: a level no work backs is never called work, and says what was not inspected.
        if (work.length === 0)
          return interviewOnly.includes(c)
            ? `${head}the Round 1 interview shows ${level}${claims}; no work has been inspected for it.`
            : `${head}level ${c.proven.level} is on record, ${meetsNeed(c) ? 'which meets the need' : 'short of the need'}${claims}; no inspected work is available for it.`;
        const checked = work.some((item) => item.provenance === 'corroborated');
        return `${head}${checked ? 'independently checked' : 'submitted'} work shows ${level}${claims}.`;
      }
      return c.claimedLevel > 0
        ? `${head}a claim with nothing to inspect, level ${c.claimedLevel} if it holds.`
        : `${head}no evidence yet.`;
    }),
  ];
  const work = [...new Set(heaviest.flatMap((c) => [...c.proven.itemIds, ...c.claimItemIds]))]
    .flatMap((id) => byId.get(id) ?? [])
    .filter((item) => !isNote(item))
    .slice(0, MAX_WORK);
  // The notes behind a level the interview alone backs first, then the latest; sent oldest first.
  const behind = new Set(interviewOnly.flatMap(notesOn));
  const kept = new Set(
    allNotes
      .toSorted((a, b) => Number(behind.has(b)) - Number(behind.has(a)) || allNotes.indexOf(b) - allNotes.indexOf(a))
      .slice(0, MAX_NOTES),
  );
  const notes = allNotes.filter((note) => kept.has(note));
  const items = [...work, ...notes].map((item) => ({
    id: item.id,
    label: item.source.label,
    kind: KIND[item.source.kind],
    text: item.excerpt,
  }));
  return [{ id: FACTS_ID, label: 'Assessment', kind: 'document', text: lines.join('\n') }, ...items];
}
