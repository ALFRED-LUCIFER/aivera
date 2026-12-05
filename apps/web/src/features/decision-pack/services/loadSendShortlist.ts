import { calendarDate, undoable, UNDO_MS, PackError } from '@credalent/decisions';
import { defaultTimeZone } from '@credalent/i18n';
import { IntakeError } from '@credalent/intake';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { forbidden } from 'next/navigation';
import { z } from 'zod';
import { toCandidateRows } from '@/features/ranking/domain/ranking.ts';
import { getAssessment } from '@/server/assessment';
import { getIdentity } from '@/server/auth';
import { getDecisions } from '@/server/decisions';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { outboundOn } from '@/server/notifications';
import { clientName, getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import {
  answerByChoices,
  shortlistRows,
  type SendPage,
  type SentShortlist,
  type ShortlistRow,
} from '../domain/send.ts';

/**
 * The job's ranked candidates as Simple mode shows them (AIV-P1-263's rules), in rank order, and how many people applied:
 * intake's applicants joined to assessment's ranking, both of which check the job for the member. Names from another
 * rubric version never show.
 */
export async function shortlistIn(
  ctx: WorkspaceContext,
  jobId: string,
): Promise<{ rows: ShortlistRow[]; applicants: number }> {
  const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
  const ranking = await getAssessment().listRanking(ctx, jobId);
  const people = new Set(applicants.map((a) => a.personId)).size;
  if (ranking.status !== 'ranked') return { rows: [], applicants: people };
  const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
  const names = new Map(
    rubric?.id === ranking.rubricVersionId ? rubric.competencies.map((c) => [c.id, c.name] as const) : [],
  );
  return { rows: shortlistRows(toCandidateRows(applicants, ranking.rows, (id) => names.get(id))), applicants: people };
}

/**
 * The latest send on the job with a live link (one undone or revoked has nothing left to track): its pack's links, what
 * the client did through them, and the interviews booked for its people.
 */
async function latestSend(ctx: WorkspaceContext, jobId: string, packIds: string[]): Promise<SentShortlist | null> {
  const decisions = getDecisions();
  for (const packId of packIds) {
    const links = await decisions.listShares(ctx, packId);
    const [first] = links.toSorted((a, b) => a.sharedAt.getTime() - b.sharedAt.getTime());
    const live = links.filter((l) => l.state === 'active');
    if (!first || live.length === 0) continue;
    const pack = await decisions.getPack(ctx, packId);
    const members = new Set(pack?.members.map((m) => m.candidateId));
    const now = new Date();
    const booked = (await getInterviews().listInterviews(ctx, 'ongoing')).filter(
      (i) => i.jobId === jobId && members.has(i.candidateId) && i.scheduledAt !== null,
    );
    return {
      packId,
      client: first.clientName,
      sharedAt: first.sharedAt,
      today: calendarDate(first.sharedAt, defaultTimeZone) === calendarDate(now, defaultTimeZone),
      undoUntil:
        live.length > 0 && live.every((l) => undoable(l, now)) ? new Date(first.sharedAt.getTime() + UNDO_MS) : null,
      openedAt:
        links
          .flatMap((l) => l.lastOpenedAt ?? [])
          .toSorted((a, b) => a.getTime() - b.getTime())
          .at(0) ?? null,
      decided: Math.max(0, ...links.map((l) => l.responses.length)),
      of: members.size,
      interviews: new Set(booked.map((i) => i.candidateId)).size,
      links: live.map((l) => ({ shareId: l.id, client: l.clientName })),
    };
  }
  return null;
}

/**
 * "Send the shortlist" (AIV-P1-268): the job's ranked candidates with Simple mode's figures, the job's hiring owner as
 * the recipient offered, the answer-by days in the workspace's time zone, the latest send and the earlier shortlists.
 * Admins and recruiters on the job (`pack.prepare`); a hiring owner or interviewer gets the 403 page. 'notFound' for a
 * job the member cannot see or a malformed id; null with no workspace. Reads only: nothing is shared from here.
 */
export async function loadSendShortlist(jobId: string): Promise<SendPage | 'notFound' | null> {
  if (!z.uuid().safeParse(jobId).success) return 'notFound';
  try {
    const result = await inActiveWorkspace(async (ctx): Promise<SendPage | 'notFound'> => {
      const header = await getJobs().getJobHeader(ctx, jobId);
      if (!header) return 'notFound';
      await getWorkspaces().authorize(ctx, 'pack.prepare', { jobId, clientId: header.job.clientId });
      const ownerId = header.job.hiringOwnerUserId;
      const owner = ownerId ? await getIdentity().getUser(ownerId) : null;
      const me = await getIdentity().getUser(ctx.userId, ctx);
      // Newest first; a decided pack is still an earlier shortlist, opened on its own page.
      const packs = await getDecisions().listPacks(ctx, jobId);
      const { rows, applicants } = await shortlistIn(ctx, jobId);
      return {
        jobId,
        job: header.job.title,
        client: await clientName(ctx, header.job.clientId),
        location: header.job.location,
        applicants,
        rows,
        recipient: owner ? { name: owner.displayName ?? owner.email, email: owner.email } : null,
        answerBy: answerByChoices(new Date(), defaultTimeZone),
        outbound: outboundOn(),
        workspace: (await getWorkspaces().getWorkspace(ctx))?.name ?? '',
        sender: me?.displayName ?? '',
        sent: await latestSend(
          ctx,
          jobId,
          packs.map((p) => p.id),
        ),
        earlier: packs.map((p) => ({ id: p.id, name: p.name, members: p.candidateIds.length })),
      };
    });
    return result ? result.value : null;
  } catch (error) {
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof IntakeError || error instanceof PackError) return 'notFound';
    throw error;
  }
}
