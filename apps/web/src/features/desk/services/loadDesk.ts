import { UNNAMED_APPLICANT } from '@credalent/candidates';
import type { WorkspaceContext } from '@credalent/workspaces';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { getIdentity } from '@/server/auth';
import { getEvidence } from '@/server/evidence';
import { getFiles } from '@/server/files';
import { getJobs } from '@/server/jobs';
import { getCandidates } from '@/server/people';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { getDecisions } from '@/server/decisions';
import { approvalItems, toApproveItems, type AnsweredItem, type ClientLinkItem, type Desk } from '../domain/desk.ts';

/**
 * The member's answered evidence requests whose answers have been read (AIV-P1-042), each with the candidate's name, the
 * job's title and how many of the candidate's uploads the malware scan refused. The evidence, candidates, jobs and files
 * modules each authorise their own read (admins and recruiters).
 */
async function answeredItems(ctx: WorkspaceContext): Promise<AnsweredItem[]> {
  const answered = await getEvidence().listAnsweredRequests(ctx);
  if (!answered.length) return [];
  // No storage account: nothing could be uploaded, so nothing was refused.
  const refused =
    (await getFiles()?.files.refusedUploadCounts(
      ctx,
      answered.map((a) => a.requestId),
    )) ?? new Map<string, number>();
  const items: AnsweredItem[] = [];
  // One after another: the reads share the request's transaction.
  // shortcut: two reads per answered request; batch them if a recruiter's desk holds more than a few dozen.
  for (const a of answered) {
    const person = await getCandidates().getPerson(ctx, a.candidateId);
    const job = await getJobs().getJob(ctx, a.jobId);
    if (!person || !job) continue;
    items.push({
      requestId: a.requestId,
      // An applicant still unnamed (no CV read yet) is "An applicant", never the intake placeholder.
      candidate: person.displayName === UNNAMED_APPLICANT ? null : person.displayName,
      job: job.title,
      href: profileHref(a.candidateId, a.jobId),
      refused: refused.get(a.requestId) ?? 0,
    });
  }
  return items;
}

/**
 * The member's own client links (AIV-P2-015): those the client answered ("Client decisions received"), and the active
 * ones still waiting on the client, which leave "Waiting on others" once the client responds. The decisions module lists
 * only links on jobs the member can see; the jobs module names each job.
 */
async function clientLinkItems(ctx: WorkspaceContext): Promise<Desk['clients']> {
  const received: ClientLinkItem[] = [];
  const waiting: ClientLinkItem[] = [];
  for (const link of await getDecisions().listMyClientLinks(ctx)) {
    if (!link.respondedAt && link.state !== 'active') continue;
    const job = await getJobs().getJob(ctx, link.jobId);
    if (!job) continue;
    const item = { shareId: link.id, job: job.title, client: link.clientName, href: packHref(link.jobId, link.packId) };
    (link.respondedAt ? received : waiting).push(item);
  }
  return { received, waiting };
}

/**
 * My desk: the rubrics waiting for your approval (AIV-P1-084, admins and recruiters only, ADR-014), your answered
 * evidence requests (AIV-P1-042, admins and recruiters only) and the rubric approvals waiting on others (AIV-P1-014)
 * through `listRubricApprovals`, which checks `job.list` and the member's job scope, with each hiring owner named by
 * their title in the workspace, else their name. Null when there is no workspace.
 */
export async function loadDesk(): Promise<Desk | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const sends = ctx.role === 'admin' || ctx.role === 'recruiter';
    return {
      rows: await getJobs().listRubricApprovals(ctx),
      toApprove: sends ? toApproveItems(await getJobs().listRubricsToApprove(ctx)) : null,
      answered: sends ? await answeredItems(ctx) : null,
      clients: await clientLinkItems(ctx),
      workspaceId: ctx.workspaceId,
    };
  });
  if (!result) return null;
  const { rows, toApprove, answered, clients, workspaceId } = result.value;
  const ownerIds = [...new Set(rows.flatMap((r) => r.hiringOwnerUserId ?? []))];
  const owners = new Map(
    await Promise.all(
      ownerIds.map(async (id) => {
        const title = (await getWorkspaces().getMembership(id, workspaceId))?.title;
        const user = title ? null : await getIdentity().getUser(id);
        return [id, title || user?.displayName || user?.email || ''] as const;
      }),
    ),
  );
  return { toApprove, answered, approvals: approvalItems(rows, owners), clients };
}
