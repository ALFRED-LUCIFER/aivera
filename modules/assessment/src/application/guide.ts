import {
  CANDIDATE_PLACEHOLDER,
  GENERATE_GUIDE_VERSION,
  generateGuideRequest,
  SchemaMismatch,
  type AiClient,
  type GuideGapInput,
  type Identifiers,
  type Source,
} from '@credalent/ai';
import type { Tx } from '@credalent/db';
import type { EvidenceItemView } from '@credalent/evidence';
import { log } from '@credalent/observability';
import {
  competencySourceId,
  selectGaps,
  storedGaps,
  type Gap,
  type QuestionCitation,
  type SuggestedGap,
} from '../domain/questions.ts';
import type { StoredAssessment } from './assessment.ts';
import { KIND, unusable } from './explain.ts';

/** At most this many gaps go in one interview's guide, heaviest first (AIV-P2-003: "at most 3 for Round 1"). */
export const MAX_GUIDE_GAPS = 3;

/** One competency of an interview guide: the suggested questions' gap with what the guide adds (AIV-P2-003). */
export type GuideGap = SuggestedGap & {
  /** To the candidate, at most 50 words: what this part covers, with no score, label or judgement. */
  description: string;
  liveTask: {
    scenario: string;
    minutes: number;
    aiPolicy: 'allowed_with_disclosure' | 'not_allowed';
    citations: QuestionCitation[];
  } | null;
  /** The "Walk through ..." question of a competency whose evidence the candidate could not share, else null. */
  probe: string | null;
};

/**
 * A drafted guide. `no_gaps`: none of the interview's competencies is a gap in the latest snapshot. `failed`: no
 * snapshot on the approved rubric, no model, a spent budget, or an answer rejected twice; `reason` is a rule or error
 * name, never output. `ready`: the gaps, in the guide's order.
 */
export type GuideDraft =
  | { status: 'no_gaps' }
  | { status: 'failed'; reason: string }
  | { status: 'ready'; promptVersion: string; gaps: GuideGap[] };

/** What drafting reads, all as the system in the worker's workspace transaction (the interview was authorised when planned). */
export type GuidePorts = {
  latest(tx: Tx, workspaceId: string, candidateId: string, jobId: string): Promise<StoredAssessment | null>;
  approvedRubric(
    tx: Tx,
    workspaceId: string,
    jobId: string,
  ): Promise<{ id: string; competencies: readonly { id: string; name: string; evidenceExpected: string }[] } | null>;
  evidence(tx: Tx, workspaceId: string, candidateId: string, jobId: string): Promise<EvidenceItemView[]>;
  /** The "What would change this" checks of the candidate's newest evidence mapping for the job (AIV-P1-027). */
  changes(
    tx: Tx,
    workspaceId: string,
    candidateId: string,
    jobId: string,
  ): Promise<readonly { competencyId: string; text: string | null }[]>;
  jobOf(tx: Tx, workspaceId: string, jobId: string): Promise<{ title: string; domainPack: string | null } | null>;
  identifiersOf(tx: Tx, workspaceId: string, candidateId: string): Promise<Identifiers | null | undefined>;
  ai: Pick<AiClient, 'generateStructured'> | undefined;
};

/**
 * What the model reads for each gap, labelled `C1`, `C2`, ... so no opaque id reaches the model: its competency's name
 * and meaning (the rubric's evidence expected), its levels and its sources. Each cited evidence item's excerpt is a
 * source; a competency with no evidence item is a source of its own (its rubric line); the items' limits and the
 * mapping's "What would change this" checks follow as one notes source a gap, after every evidence source, so an item
 * keeps its label whatever notes there are. `labels` maps each label back to its gap.
 */
// shortcut: the same sources as assessment.suggestQuestions builds in questions.ts, kept apart while that prompt is
// being reworked (AIV-P1-215 dropped the meaning the guide needs); share one builder once both settle.
export function guidePrompt(
  gaps: readonly Gap[],
  rubric: readonly { id: string; name: string; evidenceExpected: string }[],
  items: ReadonlyMap<string, EvidenceItemView>,
  changes: readonly { competencyId: string; text: string | null }[],
) {
  const competencies = new Map(rubric.map((c) => [c.id, c]));
  const sources: Source[] = [];
  const notes: Source[] = [];
  const labels = new Map<string, Gap>();
  const listed: GuideGapInput[] = gaps.flatMap((gap, i) => {
    const competency = competencies.get(gap.competencyId);
    if (!competency) return [];
    const cited = gap.itemIds.flatMap((id) => items.get(id) ?? []);
    const own = cited.length
      ? cited.map((item) => ({
          source: { id: item.id, kind: KIND[item.source.kind], text: item.excerpt },
          evidence: `${item.strength}, ${item.provenance}`,
        }))
      : [
          {
            source: {
              id: competencySourceId(gap.competencyId),
              kind: 'job_description' as const,
              text: `${competency.name}: ${competency.evidenceExpected}`,
            },
            evidence: 'the rubric, no evidence yet',
          },
        ];
    for (const { source } of own) if (!sources.some((s) => s.id === source.id)) sources.push(source);
    // Text an earlier model call wrote about the candidate's sources: a source block (untrusted, identifiers
    // replaced), never the prompt. It aims a question; the schema refuses a citation of it.
    const lines = [
      ...new Set(cited.map((item) => `Limit: ${item.limit}`)),
      ...changes.flatMap((c) =>
        c.competencyId === gap.competencyId && c.text ? [`Would change this: ${c.text}`] : [],
      ),
    ];
    const listedSources: GuideGapInput['sources'][number][] = own.map(({ source, evidence }) => ({
      id: source.id,
      evidence,
    }));
    if (lines.length) {
      const source = { id: `notes:${gap.competencyId}`, kind: 'document' as const, text: lines.join('\n') };
      notes.push(source);
      listedSources.push({ id: source.id, evidence: 'notes on this evidence, never cited', notes: true });
    }
    const label = `C${i + 1}`;
    labels.set(label, { ...gap, itemIds: cited.map((item) => item.id) });
    return [
      {
        id: label,
        name: competency.name,
        meaning: competency.evidenceExpected,
        levelNeeded: gap.levelNeeded,
        provenLevel: gap.provenLevel,
        claimedLevel: gap.claimedLevel,
        // "To check in interview": the candidate chose "I cannot share this" for this evidence (AIV-P1-042).
        cannotShare: cited.some((item) => item.provenance === 'awaiting-defence'),
        sources: listedSources,
      },
    ];
  });
  return { listed, sources: [...sources, ...notes], labels };
}

const plain = (text: string) => text.replaceAll(CANDIDATE_PLACEHOLDER, 'the candidate');
const reasonOf = (error: Error) =>
  error instanceof SchemaMismatch ? (error.rules[0]?.split(':')[1] ?? 'schema') : error.name;

/**
 * The interview guide for one interview (AIV-P2-003): the interview's competencies that are gaps in the candidate's
 * latest snapshot (`selectGaps`: below the job's need or resting on a claim, heaviest first), at most three, each with
 * a description, two or three questions and an optional live task from `interviews.generateGuide`, every one citing
 * the gap's evidence. A gap whose evidence the candidate chose to walk through in the interview ("I cannot share
 * this", "To check in interview") gets a "Walk through ..." probe as its first question. Reads only: it changes no
 * score, stage or rank (AGENTS.md 1.5).
 */
export async function draftGuide(
  ports: GuidePorts,
  tx: Tx,
  workspaceId: string,
  { candidateId, jobId, competencyIds }: { candidateId: string; jobId: string; competencyIds: readonly string[] },
): Promise<GuideDraft> {
  const snapshot = await ports.latest(tx, workspaceId, candidateId, jobId);
  const rubric = await ports.approvedRubric(tx, workspaceId, jobId);
  if (!snapshot || rubric?.id !== snapshot.rubricVersionId) return { status: 'failed', reason: 'not_assessed' };
  const gaps = selectGaps(snapshot)
    .filter((g) => competencyIds.includes(g.competencyId))
    .slice(0, MAX_GUIDE_GAPS);
  if (gaps.length === 0) return { status: 'no_gaps' };
  const job = await ports.jobOf(tx, workspaceId, jobId);
  if (!ports.ai || !job) return { status: 'failed', reason: ports.ai ? 'no_job' : 'no_model' };

  const items = new Map((await ports.evidence(tx, workspaceId, candidateId, jobId)).map((i) => [i.id, i]));
  const changes = await ports.changes(tx, workspaceId, candidateId, jobId);
  const { listed, sources, labels } = guidePrompt(gaps, rubric.competencies, items, changes);
  const cannotShare = (label: string) =>
    (labels.get(label)?.itemIds ?? []).some((id) => items.get(id)?.provenance === 'awaiting-defence');
  try {
    const answer = await ports.ai.generateStructured({
      ...generateGuideRequest(job, listed, sources),
      workspaceId,
      jobId,
      identifiers: (await ports.identifiersOf(tx, workspaceId, candidateId)) ?? undefined,
    });
    const guide = answer.gaps.flatMap((answered): GuideGap[] => {
      const gap = labels.get(answered.competencyId);
      const [stored] = storedGaps(
        [{ ...answered, questions: answered.questions.map((q) => ({ ...q, text: plain(q.text) })) }],
        labels,
      );
      if (!gap || !stored) return [];
      const own = competencySourceId(gap.competencyId);
      const task = answered.liveTask;
      return [
        {
          ...stored,
          questions: stored.questions.map((q) => ({
            ...q,
            strongAnswer: plain(q.strongAnswer),
            weakAnswer: plain(q.weakAnswer),
          })),
          description: plain(answered.description),
          liveTask: task && {
            scenario: plain(task.scenario),
            minutes: task.minutes,
            aiPolicy: task.aiPolicy,
            citations: task.citations.flatMap(({ sourceId, quote }): QuestionCitation[] =>
              sourceId === own
                ? [{ itemId: null, quote }]
                : gap.itemIds.includes(sourceId)
                  ? [{ itemId: sourceId, quote }]
                  : [],
            ),
          },
          probe: cannotShare(answered.competencyId) ? (stored.questions[0]?.text ?? null) : null,
        },
      ];
    });
    return { status: 'ready', promptVersion: GENERATE_GUIDE_VERSION, gaps: guide };
  } catch (error) {
    if (!unusable(error)) throw error;
    const reason = reasonOf(error);
    // The rule's name only: no output, quote or candidate value reaches the log (AGENTS.md 1.2).
    log.warn(
      { 'credalent.ai.task': 'interviews.generateGuide', 'error.type': error.name, code: reason },
      'interview guide not generated',
    );
    return { status: 'failed', reason };
  }
}
