import { UNNAMED_APPLICANT } from '@credalent/candidates';
import { defaultTimeZone } from '@credalent/i18n';
import type { UndeliveredRequest } from '@credalent/evidence';
import type { Job } from '@credalent/jobs';
import type { WorkspaceContext } from '@credalent/workspaces';
import { profileHref } from '@/features/evidence-profile/domain/profile.ts';
import { packHref } from '@/features/ranking/domain/pack.ts';
import { toInterviewRows } from '@/features/interviews';
import { getAssessment } from '@/server/assessment';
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
  dayPart,
  isShared,
  jobCard,
  proofItem,
  toApproveItems,
  undeliveredItems,
  type AnsweredItem,
  type ClientLinkItem,
  type Desk,
  type JobCard,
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
async function undelivered(ctx: WorkspaceContext, rows: UndeliveredRequest[]): Promise<Unaged<YouItem>[]> {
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
 * "Your jobs" and the action cards the open jobs hold (AIV-P1-266), read through each contract, which authorises it and
 * the member's job scope: every job's ranking from one assessment read, the workspace's packs from one decisions read
 * (admins, recruiters and hiring owners, `pack.view`), and per job its applications (`candidate.view`) and, for admins
 * and recruiters, its evidence requests still with candidates. Reads one after another: they share the request's
 * transaction.
 * shortcut: one applications read per open job, and for admins and recruiters one evidence-requests read; add
 * workspace-wide reads to intake and evidence when a desk holds more than a few dozen open jobs.
 */
async function jobItems(
  ctx: WorkspaceContext,
  open: Job[],
  sends: boolean,
  now: Date,
  notDelivered: readonly UndeliveredRequest[],
) {
  if (ctx.role === 'interviewer') return { jobs: null, interview: [], proof: [], shortlists: [], triage: [] };
  const clients = sends
    ? new Map((await getWorkspaces().listClients(ctx)).map((c) => [c.id, c.name] as const))
    : new Map<string, string>();
  const rankings = await getAssessment().listRankings(
    ctx,
    open.map((j) => j.id),
  );
  const packs = await getDecisions().listWorkspacePacks(ctx);
  const jobs: JobCard[] = [];
  const interview: Unaged<YouItem>[] = [];
  const proof: Unaged<YouItem>[] = [];
  const shortlists: Unaged<YouItem>[] = [];
  const arrivals: number[] = [];
  for (const job of open) {
    const client = (job.clientId && clients.get(job.clientId)) || null;
    const applications = await getIntake().listApplicationsForJob(ctx, job.id);
    const jobPacks = packs.filter((p) => p.jobId === job.id);
    const { card, toInvite } = jobCard({ ...job, client }, applications, rankings[job.id], jobPacks, sends);
    jobs.push(card);
    if (!sends) continue;
    // Sharing a shortlist is for admins and recruiters (`pack.share`); a hiring owner gets no card they cannot act on.
    for (const p of jobPacks)
      if (p.status === 'ready' && !isShared(p))
        shortlists.push({
          kind: 'pack',
          key: `pack-${p.id}`,
          jobId: job.id,
          packId: p.id,
          job: job.title,
          client,
          since: p.preparedAt,
        });
    // Choosing for interview is for admins and recruiters (`interview.schedule`), as the ranking offers it.
    if (toInvite.length)
      interview.push({
        kind: 'interview',
        key: `interview-${job.id}`,
        jobId: job.id,
        job: job.title,
        applicationIds: toInvite,
        since: now,
      });
    // The Inbox's applications: not yet assessed.
    for (const a of applications)
      if (a.stage === 'new' || a.stage === 'first_pass_done')
        arrivals.push(Math.min(now.getTime(), a.receivedAt.getTime()));
    // A request whose email was not delivered is the "Send again" card's, not waiting on the candidate.
    const bounced = new Set(notDelivered.filter((r) => r.jobId === job.id).map((r) => r.candidateId));
    const requests = await getEvidence().listOpenRequests(ctx, job.id);
    const waiting = proofItem(
      job,
      requests.filter((r) => !bounced.has(r.candidateId)),
    );
    if (waiting) proof.push(waiting);
  }
  const triage: Unaged<YouItem>[] = arrivals.length
    ? [{ kind: 'triage', key: 'triage', job: '', count: arrivals.length, since: new Date(Math.min(...arrivals)) }]
    : [];
  return { jobs, interview, proof, shortlists, triage };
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
 * My desk in Simple mode (AIV-P1-266), read through each source module's contract, which checks the member's role and
 * job scope. Every member but an interviewer gets a card per open job they may see; admins and recruiters also the
 * candidates to invite, the evidence waiting on proof, the rubrics to approve, the applications to triage, the requests not delivered and the
 * answered ones and the shortlists to send; a hiring owner the rubrics sent to them; every member their own scorecards
 * and the rubric approvals waiting on others (AIV-P1-014). Null when there is no workspace.
 */
export async function loadDesk(): Promise<Desk | null> {
  const now = new Date();
  const timeZone = defaultTimeZone;
  const result = await inActiveWorkspace(async (ctx): Promise<Desk> => {
    const sends = ctx.role === 'admin' || ctx.role === 'recruiter';
    const open = (await getJobs().listJobs(ctx)).filter((j) => j.stage !== 'closed');
    const approvals = await getJobs().listRubricApprovals(ctx);
    // A version sent to this hiring owner waits on them, not on others.
    const isMine = (r: (typeof approvals)[number]) =>
      r.status === 'awaiting_approval' && ctx.role === 'hiring_owner' && r.hiringOwnerUserId === ctx.userId;
    const owners = await ownerNames(
      ctx,
      approvals.flatMap((r) => r.hiringOwnerUserId ?? []),
    );
    const notDelivered = sends ? await getEvidence().listUndeliveredRequests(ctx) : [];
    const held = await jobItems(ctx, open, sends, now, notDelivered);
    const clients = await clientLinks(ctx);
    const you = [
      ...byAge(held.interview, now, timeZone),
      ...byAge(held.proof, now, timeZone),
      ...byAge(held.shortlists, now, timeZone),
      ...byAge(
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
          ...held.triage,
          ...(await undelivered(ctx, notDelivered)),
          ...(await scorecards(ctx, now)),
        ],
        now,
        timeZone,
      ),
    ] as YouItem[];
    const others = [
      ...approvalItems(
        approvals.filter((r) => !isMine(r)),
        owners,
        now,
        timeZone,
      ),
      ...(byAge(clients.waiting, now, timeZone) as OthersItem[]),
    ];
    return {
      today: now,
      part: dayPart(now, timeZone),
      you,
      others,
      answered: sends ? await answeredItems(ctx) : [],
      clientsReceived: clients.received,
      jobs: held.jobs,
      canAddJob: sends,
    };
  });
  return result?.value ?? null;
}
