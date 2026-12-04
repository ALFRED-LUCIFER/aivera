import { UNNAMED_APPLICANT } from '@credalent/candidates';
import { defaultTimeZone } from '@credalent/i18n';
import { calendarDay, monthlyTarget } from '@credalent/insights';
import type { DeskJob } from '@credalent/jobs';
import type { WorkspaceContext } from '@credalent/workspaces';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { toInterviewRows } from '@/features/interviews';
import { getIdentity } from '@/server/auth';
import { getDecisions } from '@/server/decisions';
import { getEvidence } from '@/server/evidence';
import { getFiles } from '@/server/files';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { getCandidates } from '@/server/people';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import {
  approvalItems,
  byAge,
  closedThisMonth,
  evidenceItems,
  paceRows,
  toApproveItems,
  undeliveredItems,
  WAITING_STATUSES,
  type AnsweredItem,
  type ClientLinkItem,
  type Desk,
  type Owner,
  type OthersItem,
  type Unaged,
  type YouItem,
} from '../domain/desk.ts';

// An applicant still unnamed (no CV read yet) is "An applicant", never the intake placeholder.
const shownName = (name: string | null | undefined) => (!name || name === UNNAMED_APPLICANT ? null : name);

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
      candidate: shownName(person.displayName),
      job: job.title,
      href: profileHref(a.candidateId, a.jobId),
      refused: refused.get(a.requestId) ?? 0,
    });
  }
  return items;
}

/**
 * Evidence requests whose email was not delivered (AIV-P1-170), each named with its candidate and job. The evidence,
 * candidates and jobs modules each authorise their own read (admins and recruiters).
 */
async function undelivered(ctx: WorkspaceContext): Promise<Unaged<YouItem>[]> {
  const rows = await getEvidence().listUndeliveredRequests(ctx);
  const jobs = new Map<string, string>();
  const names = new Map<string, string | null>();
  // One after another: the reads share the request's transaction.
  // shortcut: two reads per undelivered request; batch them if a desk holds more than a few dozen.
  for (const r of rows) {
    const job = await getJobs().getJob(ctx, r.jobId);
    if (job) jobs.set(r.jobId, job.title);
    names.set(r.requestId, shownName((await getCandidates().getPerson(ctx, r.candidateId))?.displayName));
  }
  return undeliveredItems(rows, jobs, names);
}

/**
 * What the open jobs hold, read through each contract, which authorises it and the member's job scope: ready packs
 * (admins, recruiters and hiring owners, `pack.view`), and for admins and recruiters the evidence requests still with
 * candidates and the new applications. Reads one after another: they share the request's transaction.
 * shortcut: up to three reads per open job; add workspace-wide reads to decisions, evidence and intake when a desk holds
 * more than a few dozen open jobs.
 */
async function jobItems(ctx: WorkspaceContext, jobs: DeskJob[], sends: boolean, now: Date) {
  const you: Unaged<YouItem>[] = [];
  const others: Unaged<OthersItem>[] = [];
  const openRequests = new Map<string, number>();
  const arrivals: number[] = [];
  for (const job of jobs) {
    if (sends)
      for (const a of await getIntake().listNewApplications(ctx, job.id))
        // Floored at now: an application with no arrival recorded waits since today, never since Math.min()'s Infinity.
        arrivals.push(Math.min(now.getTime(), ...a.arrivals.map((r) => r.receivedAt.getTime())));
    // Packs and evidence requests come after assessment, which needs an approved rubric.
    if (!job.rubric.approved) continue;
    for (const p of await getDecisions().listPacks(ctx, job.id))
      if (p.status === 'ready')
        you.push({
          kind: 'pack',
          key: `pack-${p.id}`,
          jobId: job.id,
          packId: p.id,
          job: job.title,
          members: p.candidateIds.length,
          since: p.preparedAt,
        });
    if (!sends) continue;
    const requests = await getEvidence().listOpenRequests(ctx, job.id);
    const waiting = requests.filter((r) => WAITING_STATUSES.includes(r.status));
    openRequests.set(job.id, waiting.length);
    // Only a job's single waiting request names its candidate.
    const names = new Map<string, string | null>();
    const [only] = waiting;
    if (only && waiting.length === 1)
      names.set(only.candidateId, shownName((await getCandidates().getPerson(ctx, only.candidateId))?.displayName));
    others.push(...evidenceItems({ id: job.id, title: job.title }, requests, names));
  }
  if (arrivals.length)
    you.push({
      kind: 'triage',
      key: 'triage',
      job: '',
      count: arrivals.length,
      since: new Date(Math.min(...arrivals)),
    });
  return { you, others, openRequests };
}

/**
 * The member's own client links (AIV-P2-015): those the client answered ("Client decisions received"), and the active
 * ones still waiting on the client, which leave "Waiting on others" once the client responds. The decisions module lists
 * only links on jobs the member can see (admins and recruiters); the jobs module names each job.
 */
async function clientLinks(ctx: WorkspaceContext) {
  const received: ClientLinkItem[] = [];
  const waiting: Unaged<OthersItem>[] = [];
  for (const link of await getDecisions().listMyClientLinks(ctx)) {
    if (!link.respondedAt && link.state !== 'active') continue;
    const job = await getJobs().getJob(ctx, link.jobId);
    if (!job) continue;
    const item = { shareId: link.id, job: job.title, client: link.clientName, href: packHref(link.jobId, link.packId) };
    if (link.respondedAt) received.push(item);
    else waiting.push({ kind: 'client', key: `client-${link.id}`, since: link.sharedAt, ...item });
  }
  return { received, waiting };
}

/** The member's own interviews whose scorecard is due, under way, or held today (AIV-P2-006). */
async function scorecards(ctx: WorkspaceContext, now: Date): Promise<Unaged<YouItem>[]> {
  const mine = (await getInterviews().listInterviews(ctx, 'ongoing')).filter((i) => i.interviewerUserId === ctx.userId);
  return (await toInterviewRows(ctx, mine, now))
    .filter((r) => r.status === 'scorecard_due' || r.status === 'in_progress' || (r.status === 'scheduled' && r.today))
    .map((r) => ({
      kind: 'scorecard',
      key: `scorecard-${r.id}`,
      interviewId: r.id,
      job: r.job,
      candidate: r.candidate,
      round: r.round,
      scheduledAt: r.scheduledAt,
      today: r.today,
      since: r.scheduledAt ? new Date(r.scheduledAt) : now,
    }));
}

/**
 * Each hiring owner named as their title in the workspace ("the VP Engineering"), else their name. Every read in the
 * context's transaction: a second pooled connection while it is held can exhaust the pool (as loadMembers).
 */
async function ownerNames(ctx: WorkspaceContext, ids: string[]): Promise<Map<string, Owner>> {
  const wanted = new Set(ids);
  if (!wanted.size) return new Map();
  const titles = new Map((await getWorkspaces().listMembers(ctx)).map((m) => [m.userId, m.title] as const));
  const owners = new Map<string, Owner>();
  // shortcut: one identity read per untitled owner; a batch read in identity once workspaces grow.
  for (const id of wanted) {
    const title = titles.get(id);
    const user = title ? null : await getIdentity().getUser(id, ctx);
    owners.set(
      id,
      title ? { name: title, titled: true } : { name: user?.displayName || user?.email || '', titled: false },
    );
  }
  return owners;
}

/**
 * My desk (AIV-P2-016 to AIV-P2-018), read through each source module's contract, which checks the member's role and
 * job scope. Admins and recruiters get every queue, the jobs by pace and the monthly target; a hiring owner the rubrics
 * sent to them, their jobs' packs and their own scorecards; an interviewer their own scorecards. Every member sees the
 * rubric approvals waiting on others (AIV-P1-014). Null when there is no workspace.
 */
export async function loadDesk(): Promise<Desk | null> {
  const now = new Date();
  const timeZone = defaultTimeZone;
  const today = calendarDay(now, timeZone);
  const result = await inActiveWorkspace(async (ctx): Promise<Desk> => {
    const sends = ctx.role === 'admin' || ctx.role === 'recruiter';
    const all = await getJobs().listJobsForDesk(ctx);
    const open = all.filter((j) => j.stage !== 'closed');
    const approvals = await getJobs().listRubricApprovals(ctx);
    // A version sent to this hiring owner waits on them, not on others.
    const isMine = (r: (typeof approvals)[number]) =>
      r.status === 'awaiting_approval' && ctx.role === 'hiring_owner' && r.hiringOwnerUserId === ctx.userId;
    const owners = await ownerNames(
      ctx,
      approvals.flatMap((r) => r.hiringOwnerUserId ?? []),
    );
    const held = ctx.role === 'interviewer' ? null : await jobItems(ctx, open, sends, now);
    const clients = await clientLinks(ctx);
    const you = byAge(
      [
        ...(sends ? toApproveItems(await getJobs().listRubricsToApprove(ctx)) : []),
        ...approvals.filter(isMine).map((r): Unaged<YouItem> => ({
          kind: 'ownerRubric',
          key: `owner-${r.versionId}`,
          jobId: r.jobId,
          job: r.title,
          version: r.version,
          since: r.sentAt,
        })),
        ...(held?.you ?? []),
        ...(sends ? await undelivered(ctx) : []),
        ...(await scorecards(ctx, now)),
      ],
      now,
      timeZone,
    ) as YouItem[];
    const others = [
      ...approvalItems(
        approvals.filter((r) => !isMine(r)),
        owners,
        now,
        timeZone,
      ),
      ...(byAge([...(held?.others ?? []), ...clients.waiting], now, timeZone) as OthersItem[]),
    ];
    return {
      summary: {
        today: now,
        jobs: open.length,
        you: you.length,
        others: others.filter((o) => !(o.kind === 'approval' && o.done)).length,
      },
      target: sends
        ? monthlyTarget(
            (await getWorkspaces().getSettings(ctx)).monthlyCloseTarget,
            {
              closedThisMonth: closedThisMonth(all, today, timeZone),
              likely: open.filter((j) => j.stage === 'decision').length,
            },
            today,
          )
        : null,
      you,
      others,
      pace: sends ? paceRows(open, held?.openRequests ?? new Map(), now, timeZone) : null,
      answered: sends ? await answeredItems(ctx) : null,
      clientsReceived: clients.received,
      canAddJob: sends,
      canSetTarget: ctx.role === 'admin',
    };
  });
  return result?.value ?? null;
}
