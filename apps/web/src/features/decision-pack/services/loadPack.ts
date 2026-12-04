import { PackError, type PackView } from '@credalent/decisions';
import { IntakeError } from '@credalent/intake';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { forbidden } from 'next/navigation';
import { z } from 'zod';
import { needRows, type NeedRow } from '@/features/evidence-profile/domain/needs.ts';
import { questionsView } from '@/features/evidence-profile/domain/questions.ts';
import { getAssessment, readSnapshotAsSystem } from '@/server/assessment';
import { getIdentity } from '@/server/auth';
import { getDecisions } from '@/server/decisions';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { clientName, getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import {
  byBackedScore,
  byNeed,
  type CardSummary,
  type PackLink,
  packQuestions,
  type PackPage,
  type PackPreview,
  type PackQuestions,
} from '../domain/pack.ts';

const isId = (id: string) => z.uuid().safeParse(id).success;

/**
 * One decision pack of the job (AIV-P2-010): its name, the job's title, when it was prepared and on which rubric
 * version, what the role needs and its weights, and its members in pack order with the scores snapshotted when they
 * joined and their card text (AIV-P2-011). The decisions module authorises it (`pack.view`: admins, recruiters and
 * hiring owners on the job); an interviewer gets the 403 page. 'notFound' for a pack of another job or workspace, or a
 * malformed id; null with no workspace. No model is called: the card text was written when the member joined.
 */
export const loadPack = (jobId: string, packId: string): Promise<PackPage | 'notFound' | null> =>
  withPack(jobId, packId, async (_ctx, page) => page);

/**
 * The pack as the hiring owner will see it (AIV-P1-116), with `loadPack`'s access, answers and card text. Never a
 * contact detail, CV or evidence file (AGENTS.md 1.9): none is read here. Sends nothing and creates no file. AIV-P1-175
 * adds who it is prepared for, the job's counts as of now, and each member's levels from the assessment they joined
 * with, through the assessment and evidence contracts, which check the job for the member again. AIV-P1-176 adds each
 * member's stored suggested questions, read only: no model is called.
 */
export const loadPackPreview = (jobId: string, packId: string): Promise<PackPreview | 'notFound' | null> =>
  withPack(jobId, packId, readPreview);

/**
 * `loadPackPreview` inside a context already open, for "Share with client" (AIV-P2-013), which shares what this returns.
 * Throws what `getPack` throws (`ForbiddenError`, `PackError`).
 */
export const previewIn = (ctx: WorkspaceContext, jobId: string, packId: string): Promise<PackPreview | 'notFound'> =>
  isId(jobId) && isId(packId) ? openPack(ctx, jobId, packId, readPreview) : Promise.resolve('notFound');

const readPreview = async (
  ctx: WorkspaceContext,
  page: PackPage,
  { pack, header, rubric, applicants }: Opened,
): Promise<PackPreview> => {
  const { jobId } = page;
  const workspace = await getWorkspaces().getWorkspace(ctx);
  // In-house only: an agency job is prepared for its client, never the client's hiring owner by name.
  const ownerId = !header?.job.clientId && header?.job.hiringOwnerUserId;
  const owner = ownerId ? await getIdentity().getUser(ownerId) : null;
  const assessment = getAssessment();
  const statuses = await getEvidence().listCvStatuses(ctx, jobId, [...new Set(applicants.map((a) => a.personId))]);
  const assessed = (await assessment.countAssessed(ctx, [jobId]))[jobId] ?? 0;
  const names = new Map(rubric?.competencies.map((c) => [c.id, c.name] as const) ?? []);
  const levels = new Map<string, NeedRow[] | null>();
  const questions = new Map<string, PackQuestions>();
  for (const m of pack.members) {
    const latest = rubric ? await visible(() => assessment.getLatestAssessment(ctx, m.candidateId, jobId)) : null;
    // SAFETY: only the assessment the member joined with; once a newer one replaced it, "Not yet available".
    levels.set(m.candidateId, latest && latest.id === m.assessmentId ? needRows(latest.competencies, names) : null);
    const stored = rubric ? await visible(() => assessment.getSuggestedQuestions(ctx, m.candidateId, jobId)) : null;
    // The evidence names the sources; stale questions are not shown, so it is read only for a current set.
    const fresh = stored?.status === 'suggested' && !stored.stale;
    const evidence = fresh ? await getEvidence().listEvidenceForCandidate(ctx, m.candidateId, jobId) : [];
    questions.set(m.candidateId, packQuestions(stored && questionsView(stored, names, evidence)));
  }
  return {
    workspace: workspace?.name ?? '',
    name: page.name,
    job: page.job,
    preparedFor: page.client ?? (owner ? (owner.displayName ?? owner.email) : null),
    preparedAt: page.preparedAt,
    note: page.note,
    // AIV-P1-218: the decisions travel with the pack, with who recorded them and when; never the reason (audit text).
    // The recorder by display name only: an address would make the view unshareable (`raw_data_in_view`).
    decided: page.decided && { by: await displayName(pack.decisions[0]?.decidedBy), at: page.decided.at },
    competencies:
      rubric?.competencies
        .toSorted((a, b) => b.weightPercent - a.weightPercent)
        .map((c) => ({ competencyId: c.id, name: c.name, weightPercent: c.weightPercent, needed: c.levelNeeded })) ??
      null,
    counts: { cvsRead: statuses.filter((s) => s.cv?.status === 'parsed').length, assessed, asOf: new Date() },
    members: page.members.map(({ candidateId, name, backedScore, upperBound, summary, facts, decision }) => ({
      candidateId,
      name,
      backedScore,
      upperBound,
      summary,
      facts,
      decision,
      levels: levels.get(candidateId) ?? null,
      questions: questions.get(candidateId) ?? { status: 'not_suggested' },
    })),
  };
};

/** A member's display name, or null with none: never their address. */
const displayName = async (userId: string | undefined) =>
  (userId ? (await getIdentity().getUser(userId))?.displayName : null) ?? null;

/** A read of a member's assessment, or null when the reader may no longer see the member (a merged person). */
async function visible<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
}

/**
 * A member's card text: the stored summary, or while none is stored "Preparing summary". An unavailable one carries the
 * competencies meeting the job's need and those short of it, from the assessment the member joined with.
 */
async function cardOf(
  ctx: WorkspaceContext,
  member: PackView['members'][number],
  stored: PackView['summaries'][number] | undefined,
  names: ReadonlyMap<string, string>,
): Promise<CardSummary> {
  if (!stored) return { status: 'preparing' };
  if (stored.summary) return { status: 'ready', summary: stored.summary };
  // The snapshot the member joined with, never a newer result. Not authorised itself: `getPack` authorised this job.
  const snapshot = names.size ? await readSnapshotAsSystem(ctx, member.assessmentId) : null;
  const rows = snapshot ? byNeed(needRows(snapshot.competencies, names)) : null;
  return { status: 'unavailable', strengths: rows?.strengths ?? [], risks: rows?.risks ?? [] };
}

/** What `withPack` read on the way, for a reader that needs more than the page: the stored pack, the job, its rubric. */
type Opened = {
  pack: PackView;
  header: Awaited<ReturnType<ReturnType<typeof getJobs>['getJobHeader']>>;
  /** The approved rubric version, only while it is the pack's. */
  rubric: Awaited<ReturnType<ReturnType<typeof getApprovedRubricReads>['approvedRubric']>>;
  applicants: Awaited<ReturnType<ReturnType<typeof getIntake>['listApplicationsForJob']>>;
};

/** Opens the job's pack for the member as `loadPack` describes, then `read`s from it in the same context. */
async function withPack<T>(
  jobId: string,
  packId: string,
  read: (ctx: WorkspaceContext, page: PackPage, opened: Opened) => Promise<T>,
): Promise<T | 'notFound' | null> {
  if (!isId(jobId) || !isId(packId)) return 'notFound';
  try {
    const result = await inActiveWorkspace((ctx) => openPack(ctx, jobId, packId, read));
    return result ? result.value : null;
  } catch (error) {
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof IntakeError || error instanceof PackError) return 'notFound';
    throw error;
  }
}

/** `withPack`'s reads in an open context. */
async function openPack<T>(
  ctx: WorkspaceContext,
  jobId: string,
  packId: string,
  read: (ctx: WorkspaceContext, page: PackPage, opened: Opened) => Promise<T>,
): Promise<T | 'notFound'> {
  const pack = await getDecisions().getPack(ctx, packId);
  // SAFETY: the job comes from the stored pack; a pack of another job under this job's address is not found.
  if (pack?.jobId !== jobId) return 'notFound';
  const header = await getJobs().getJobHeader(ctx, jobId);
  const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
  const names = new Map(applicants.map((a) => [a.personId, a.displayName] as const));
  // The workspace members who added someone or recorded the decisions, shown as the job header shows its hiring owner.
  const decidedBy = pack.decisions[0]?.decidedBy;
  const adders = new Map(
    await Promise.all(
      [
        ...new Set([
          ...pack.members.flatMap((m) => m.addedBy ?? []),
          ...(decidedBy ? [decidedBy] : []),
          ...pack.hires.map((h) => h.recordedBy),
        ]),
      ].map(async (userId) => {
        const user = await getIdentity().getUser(userId);
        return [userId, user ? (user.displayName ?? user.email) : null] as const;
      }),
    ),
  );
  // Every member's snapshot is on the pack's rubric version; once another is approved its competencies have no names.
  // Not authorised itself: `getPack` authorised this job for the member.
  const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
  const onPack = rubric?.id === pack.rubricVersionId && header?.approved?.id === rubric.id ? rubric : null;
  const competencies = new Map(onPack?.competencies.map((c) => [c.id, c.name] as const) ?? []);
  const summaries = new Map(pack.summaries.map((s) => [s.candidateId, s] as const));
  const decisions = new Map(pack.decisions.map((d) => [d.candidateId, d.decision] as const));
  const facts = new Map(pack.facts.map(({ candidateId, ...known }) => [candidateId, known] as const));
  const members: PackPage['members'] = [];
  // In reading order: highest backed score first (AIV-P1-165).
  for (const m of byBackedScore(pack.members)) {
    const by = m.addedBy && adders.get(m.addedBy);
    members.push({
      candidateId: m.candidateId,
      name: names.get(m.candidateId) ?? null,
      backedScore: m.backedScore,
      upperBound: m.upperBound,
      added: by && m.addedAt ? { by, at: m.addedAt } : null,
      summary: await cardOf(ctx, m, summaries.get(m.candidateId), competencies),
      decision: decisions.get(m.candidateId) ?? null,
      facts: facts.get(m.candidateId) ?? null,
    });
  }
  return read(
    ctx,
    {
      jobId,
      packId,
      name: pack.name,
      job: header?.job.title ?? '',
      client: await clientName(ctx, header?.job.clientId ?? null),
      preparedAt: pack.preparedAt,
      rubricVersion: header?.approved?.id === pack.rubricVersionId ? header.approved.version : null,
      role: onPack && {
        successStatement: header?.approved?.successStatement ?? '',
        competencies: onPack.competencies.map(({ name, weightPercent }) => ({ name, weightPercent })),
      },
      members,
      note: pack.note,
      mayPrepare: pack.mayPrepare,
      others: new Set(applicants.map((a) => a.personId)).size - pack.members.length,
      mayDecide: pack.mayDecide,
      // One record decides the whole pack: every decision has the same author and time.
      decided: pack.decisions[0]
        ? { by: (decidedBy && adders.get(decidedBy)) ?? null, at: pack.decisions[0].decidedAt }
        : null,
      hires: pack.hires.map((h) => ({
        candidateId: h.candidateId,
        by: adders.get(h.recordedBy) ?? null,
        at: h.recordedAt,
      })),
    },
    { pack, header, rubric: onPack, applicants },
  );
}

/**
 * The job's undecided packs for its Decision tab (AIV-P2-010), newest first. Same access as `loadPack`; null with no
 * workspace, 'notFound' for a job the member cannot see or a malformed id.
 */
export async function loadJobPacks(jobId: string): Promise<PackLink[] | 'notFound' | null> {
  if (!isId(jobId)) return 'notFound';
  try {
    const result = await inActiveWorkspace(async (ctx) =>
      (await getDecisions().listPacks(ctx, jobId))
        .filter((p) => p.status === 'ready')
        .map((p) => ({ id: p.id, name: p.name, members: p.candidateIds.length })),
    );
    return result ? result.value : null;
  } catch (error) {
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError) return 'notFound';
    throw error;
  }
}
