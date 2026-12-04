import { CANDIDATE_PLACEHOLDER, firstPassRequest, type AiClient, type Identifiers, type Source } from '@credalent/ai';
import type { Tx } from '@credalent/db';
import type { EvidenceItemView } from '@credalent/evidence';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import type { RubricCompetency } from '../domain/assess.ts';
import {
  backedCount,
  backs,
  mustHaves,
  nextStep,
  QA_PACK,
  type MustHave,
  type NextStep,
  type RestsOn,
} from '../domain/firstPass.ts';
import { toLinks, type Ports, type StoredAssessment } from './assessment.ts';
import { KIND, unusable } from './explain.ts';

/** One application's first pass, on the stored result (`resultId`) it was made with. */
export type FirstPass = {
  resultId: string;
  /** Must-haves backed by Medium or Strong inspectable work, of `mustHaves.length` (at most 3). */
  backed: number;
  mustHaves: MustHave[];
  nextStep: NextStep;
  restsOn: RestsOn;
};

/** Nothing until the job has an approved rubric ("Waiting for rubric approval"); `pending` until the worker ran. */
export type FirstPassView = { status: 'awaiting_rubric' } | { status: 'pending' } | ({ status: 'done' } & FirstPass);

/** Every first pass of the job's applicants (`listFirstPasses`), or nothing until a rubric version is approved. */
export type JobFirstPasses =
  { status: 'awaiting_rubric' } | { status: 'ready'; firstPasses: (FirstPass & { candidateId: string })[] };

export type FirstPassStore = {
  has(workspaceId: string, resultId: string): Promise<boolean>;
  put(row: FirstPass & { workspaceId: string; createdAt: Date }): Promise<void>;
  /** The newest first pass of the candidate for the job on that rubric version, or null. */
  latest(workspaceId: string, candidateId: string, jobId: string, rubricVersionId: string): Promise<FirstPass | null>;
  /** `latest` for every candidate of the job with one on that rubric version. */
  latestForJob(
    workspaceId: string,
    jobId: string,
    rubricVersionId: string,
  ): Promise<(FirstPass & { candidateId: string })[]>;
};

/** The approved rubric version as the worker reads it (the jobs module's `approvedRubric`). */
export type FirstPassRubric = {
  id: string;
  competencies: readonly (RubricCompetency & { name: string; packKey: string | null })[];
};

export type FirstPassPorts = {
  firstPassFor(tx: Tx): FirstPassStore;
  /** Absent when the worker has no model: the line is then null. */
  ai?: Pick<AiClient, 'generateStructured'> | undefined;
  /** The person's identifiers the client replaces in every source (ADR-006 point 7); null: no such person. */
  identifiersOf(tx: Tx, workspaceId: string, candidateId: string): Promise<Identifiers | null>;
  /** Whether the candidate's application to the job was already submitted to a client (intake). */
  submittedToClient(tx: Tx, workspaceId: string, candidateId: string, jobId: string): Promise<boolean>;
  now(): Date;
};

const CV_ONLY = { source: 'cv_only' } as const;

/**
 * The first pass on the worker's stored result, once per result: a redelivery or an unchanged re-run calls no model.
 * Authorises nothing: the worker acts for the envelope's workspace, after `assessForJob` found the approved rubric.
 */
// shortcut: made once per stored result, so a submission recorded later (AIV-P1-102) or a Supporting item becoming
// Medium without moving the score keeps the older first pass until the next stored result; AIV-P1-102 re-runs it.
// shortcut: the model is called inside the consumer's transaction and its candidate lock, as the pack summary does;
// move it out if pilot jobs show lock timeouts.
export async function runFirstPass(
  ports: FirstPassPorts,
  tx: Tx,
  workspaceId: string,
  input: { result: StoredAssessment; rubric: FirstPassRubric; evidence: readonly EvidenceItemView[] },
): Promise<void> {
  const { result, rubric } = input;
  const store = ports.firstPassFor(tx);
  if (await store.has(workspaceId, result.id)) return;
  const links = toLinks(result.candidateId, result.jobId, input.evidence);
  const must = mustHaves(rubric.competencies, links);
  const items = new Map(input.evidence.map((item) => [item.id, item]));
  // shortcut: "automation code" is any backed repository item on the job, whatever must-have it backs; restrict it to the
  // automation competency if a pilot QA job shows a repository of something else passing for it.
  const automationCode = links.some((l) => backs(l) && items.get(l.itemId)?.source.kind === 'repository');
  const step = nextStep({
    mustHaves: must,
    alreadySubmitted: await ports.submittedToClient(tx, workspaceId, result.candidateId, result.jobId),
    // shortcut: a QA job is one whose rubric holds a competency from the QA pack, not its job type: a hand-written QA
    // rubric is never asked for a work sample. Read the job type here if a pilot QA job is set up without the pack.
    qaJob: rubric.competencies.some((c) => c.packKey === QA_PACK),
    automationCode,
  });
  const linked = new Set(links.map((l) => l.itemId));
  const cvOnly =
    linked.size > 0 &&
    must.length > 0 &&
    must.every((m) => m.status === 'claim') &&
    [...linked].every((id) => items.get(id)?.source.kind === 'cv');
  await store.put({
    resultId: result.id,
    workspaceId,
    backed: backedCount(must),
    mustHaves: must,
    nextStep: step,
    restsOn: cvOnly ? CV_ONLY : await restsOn(ports, tx, workspaceId, result.candidateId, rubric, must, items),
    createdAt: ports.now(),
  });
}

/** One model call for the line, citing the first item behind each shown must-have, backed ones first. */
async function restsOn(
  ports: FirstPassPorts,
  tx: Tx,
  workspaceId: string,
  candidateId: string,
  rubric: FirstPassRubric,
  must: readonly MustHave[],
  items: ReadonlyMap<string, EvidenceItemView>,
): Promise<RestsOn> {
  const ordered = [...must.filter((m) => m.status === 'backed'), ...must.filter((m) => m.status !== 'backed')];
  const sources: Source[] = [...new Set(ordered.flatMap((m) => m.itemIds.slice(0, 1)))].flatMap((id) => {
    const item = items.get(id);
    return item ? [{ id, kind: KIND[item.source.kind], text: item.excerpt }] : [];
  });
  if (!ports.ai || sources.length === 0) return null;
  const names = new Map(rubric.competencies.map((c) => [c.id, c.name]));
  try {
    const { restsOn: line } = await ports.ai.generateStructured({
      ...firstPassRequest(
        {
          mustHaves: must.map((m) => ({
            name: names.get(m.competencyId) ?? '',
            status: m.status,
            sourceId: m.itemIds[0],
          })),
        },
        sources,
      ),
      workspaceId,
      identifiers: (await ports.identifiersOf(tx, workspaceId, candidateId)) ?? undefined,
    });
    return {
      source: 'ai',
      text: line.text.replaceAll(CANDIDATE_PLACEHOLDER, 'the candidate'),
      claim: line.claim,
      citations: line.citations.map((c) => ({ itemId: c.sourceId, quote: c.quote, start: c.start, end: c.end })),
    };
  } catch (error) {
    if (!unusable(error)) throw error;
    // The error name only: no output, quote or candidate value reaches the log (AGENTS.md 1.2).
    log.warn(
      { 'credalent.ai.task': 'evidence.firstPass', 'error.type': (error as Error).name },
      'first pass stored without its summary line',
    );
    return null;
  }
}

export function firstPassUseCases(
  ports: Pick<Ports, 'storeFor' | 'authorize' | 'candidateJob' | 'rankingJob'> & {
    firstPassFor(tx: Tx): FirstPassStore;
  },
) {
  return {
    async getFirstPass(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<FirstPassView> {
      await ports.authorize(ctx, 'candidate.view', (await ports.candidateJob(ctx, candidateId, jobId)) ?? undefined);
      const job = await ports.rankingJob(ctx, jobId);
      // A job outside the context's job scope is refused, as in `listRanking`.
      if (!job) throw new ForbiddenError();
      if (!job.approvedVersionId) return { status: 'awaiting_rubric' };
      const found = await ports.firstPassFor(ctx.tx).latest(ctx.workspaceId, candidateId, jobId, job.approvedVersionId);
      return found ? { status: 'done', ...found } : { status: 'pending' };
    },

    async listFirstPasses(ctx: WorkspaceContext, jobId: string): Promise<JobFirstPasses> {
      const job = await ports.rankingJob(ctx, jobId);
      // A job outside the context's job scope is refused, as in `listRanking`.
      if (!job) throw new ForbiddenError();
      await ports.authorize(ctx, 'candidate.view', job.resource);
      if (!job.approvedVersionId) return { status: 'awaiting_rubric' };
      return {
        status: 'ready',
        firstPasses: await ports.firstPassFor(ctx.tx).latestForJob(ctx.workspaceId, jobId, job.approvedVersionId),
      };
    },
  };
}
