'use server';

import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { WorkspaceError, type Invitation, type WorkspaceContext } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, unstable_rethrow } from 'next/navigation';
import { getJobs } from '@/server/jobs';
import { getNotifications, outboundOn, senderFor } from '@/server/notifications';
import { getOAuth } from '@/server/oauth';
import { getAudit } from '@/server/operator';
import { getWorkspaces, inActiveWorkspace, workspaceAction } from '@/server/workspace';
import { inviteQuery } from '../domain/accept.ts';
import {
  initialInviteState,
  possessive,
  parseInviteForm,
  parseManageForm,
  copyAgainSchema,
  inviteOwnerSchema,
  type CopyAgainInput,
  type InviteOwnerInput,
  type InviteOwnerResult,
  type InviteLink,
  type InviteState,
  type ManageState,
} from '../domain/members.ts';

const MEMBERS = '/app/settings/members';

/** Only the workspace's own jobs may be named: the workspaces module does not know the jobs module's ids. */
const assertOwnJobs = async (ctx: WorkspaceContext, jobIds: string[]) => {
  const known = new Set((await getJobs().listJobs(ctx)).map((j) => j.id));
  // A job that is not the workspace's is treated as no job chosen: the form only offers the workspace's own.
  if (!jobIds.every((id) => known.has(id))) throw new WorkspaceError('jobs_required');
};

/**
 * Queues the invitation email (EInvite and ERoles artboards) in the invitation's transaction: from the inviting admin,
 * naming the jobs and clients, with the accept link. Throws when this environment cannot send email, so no invitation
 * is stored without its email.
 */
async function queueInvitationEmail(ctx: WorkspaceContext, invitation: Invitation, token: string): Promise<void> {
  const email = getNotifications();
  if (!email) throw new Error('email is not configured in this environment');
  const [sender, jobs, clients, t] = [
    await senderFor(ctx),
    await getJobs().listJobs(ctx),
    invitation.clientIds.length ? await getWorkspaces().listClients(ctx) : [],
    await getTranslations(defaultLocale, defaultTimeZone),
  ];
  const scope = [
    ...jobs.filter((j) => invitation.jobIds.includes(j.id)).map((j) => j.title),
    ...clients
      .filter((c) => invitation.clientIds.includes(c.id))
      .map((c) => t('emails.memberInvitation.allOfClient', { client: possessive(c.name) })),
  ].join(', ');
  await email.notifications.queueEmail(
    { tx: ctx.tx, workspaceId: ctx.workspaceId },
    {
      template: 'member-invitation',
      to: invitation.email,
      causedBy: invitation.id,
      sender,
      data: {
        role: invitation.role,
        scope: scope || null,
        expiresAt: invitation.expiresAt,
        link: `${email.origin}/invite${inviteQuery(token)}`,
      },
    },
  );
}

/**
 * Removes the member in one transaction (AIV-P2-060): the jobs they own first lose their hiring owner ("Hiring owner:
 * not assigned", their recruiters and admins approve its rubric, ADR-014), so no rubric email goes to them; their
 * ChatGPT and Claude connections are revoked, each audited (AIV-P1-225); the removal's audit entry is the last write.
 */
async function removeMember(ctx: WorkspaceContext, userId: string): Promise<void> {
  await getWorkspaces().authorize(ctx, 'member.invite');
  for (const job of await getJobs().listJobs(ctx))
    if (job.hiringOwnerUserId === userId) await getJobs().changeHiringOwner(ctx, job.id, null);
  // Revoked before removeMember checks membership: its refusal (not a member, the last admin) rolls the revocation back
  // with it, so no admin can cut a non-member's grants (tests/integration/src/oauth.test.ts).
  // A grant is the person's, not the workspace's, so it goes even when they belong to another workspace: they connect
  // again from there. Their other workspaces cannot be read inside this one's transaction (ADR-005 point 4).
  const as = { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } } as const;
  for (const grantId of await getOAuth().revokeGrantsOf(userId, ctx))
    await getAudit().record(as, {
      action: 'connector.grant_revoked',
      subject: { type: 'member', id: userId },
      note: 'membership_ended',
      after: { grantId },
    });
  await getWorkspaces().removeMember(ctx, userId);
}

const logFailure = (area: string, error: unknown) =>
  // The name only: an error's detail can repeat the email typed (AGENTS.md 1.2).
  log.error({ area, 'error.type': error instanceof Error ? error.name : 'unknown' }, 'members change failed');

/**
 * "Invite" (AIV-P1-003): validates the form (AGENTS.md 3.7), then, as an admin of the active workspace (`member.invite`
 * in the module; anyone else gets the 403 page), stores the invitation and queues its email in one transaction. With
 * outbound email off (AIV-P1-205) nothing is queued: the link is returned once for the admin to send themselves. The
 * workspace and the inviter come from the server, never from the form.
 */
export async function inviteMember(_previous: InviteState, form: FormData): Promise<InviteState> {
  const values = { email: String(form.get('email') ?? ''), title: String(form.get('title') ?? '') };
  const parsed = parseInviteForm(form);
  if ('error' in parsed) return { error: parsed.error, invited: null, values };
  const { input } = parsed;
  let result;
  try {
    const emailed = outboundOn();
    result = await inActiveWorkspace(async (ctx) => {
      await assertOwnJobs(ctx, input.jobIds);
      const { invitation, token } = await getWorkspaces().inviteMember(
        ctx,
        { ...input, title: input.title || null },
        emailed ? (sent, sentToken) => queueInvitationEmail(ctx, sent, sentToken) : undefined,
      );
      return { expiresAt: invitation.expiresAt.toISOString(), path: emailed ? null : `/invite${inviteQuery(token)}` };
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof WorkspaceError && error.code === 'jobs_required')
      return { error: 'jobsRequired', invited: null, values };
    logFailure('members-invite', error);
    return { error: 'failed', invited: null, values };
  }
  if (!result) forbidden();
  revalidatePath(MEMBERS);
  return { ...initialInviteState, invited: { email: input.email, ...result.value } };
}

const inviteOwner = workspaceAction(
  'job.invite_owner',
  async (ctx, input): Promise<InviteOwnerResult> => {
    // Row-level security hides another workspace's job, so a job read here is this workspace's.
    if (!(await getJobs().getJob(ctx, input.jobId))) return { ok: false };
    const emailed = outboundOn();
    const { invitation, token } = await getWorkspaces().inviteHiringOwner(
      ctx,
      input,
      emailed ? (sent, sentToken) => queueInvitationEmail(ctx, sent, sentToken) : undefined,
    );
    const link = { email: invitation.email, expiresAt: invitation.expiresAt.toISOString() };
    return { ok: true, link: emailed ? null : { ...link, path: `/invite${inviteQuery(token)}` } };
  },
  { input: inviteOwnerSchema },
);

const copyAgain = workspaceAction(
  'job.invite_owner',
  async (ctx, { jobId, invitationId }): Promise<InviteOwnerResult> => {
    const { invitation, token } = await getWorkspaces().reissueInvitationLink(ctx, invitationId, jobId);
    const expiresAt = invitation.expiresAt.toISOString();
    return { ok: true, link: { email: invitation.email, expiresAt, path: `/invite${inviteQuery(token)}` } };
  },
  { input: copyAgainSchema },
);

/** Errors leave the transaction first, so a failed email rolls its invitation back; the dialog says nothing changed. */
const answered = async (area: string, jobId: string, run: () => Promise<InviteOwnerResult>) => {
  let result: InviteOwnerResult;
  try {
    result = await run();
  } catch (error) {
    unstable_rethrow(error);
    logFailure(area, error);
    return { ok: false } as const;
  }
  revalidatePath(`/app/jobs/${jobId}`, 'layout');
  revalidatePath(MEMBERS);
  return result;
};

/**
 * "Invite a hiring owner" from Add a job and the job header (AIV-P1-280): admins and recruiters (`job.invite_owner`;
 * anyone else gets the 403 page), for a job of the workspace. The invitation names that job only, with the email queued
 * in its transaction, or, with outbound email off, the single-use link returned once. Audited with the reason.
 */
export async function inviteHiringOwner(input: InviteOwnerInput): Promise<InviteOwnerResult> {
  return answered('members-invite-owner', input.jobId, () => inviteOwner(input));
}

/** "Copy the link again" in the job header (AIV-P1-280): a new single-use link, the old one stops working. */
export async function copyInviteLinkAgain(input: CopyAgainInput): Promise<InviteOwnerResult> {
  return answered('members-copy-again', input.jobId, () => copyAgain(input));
}

/**
 * A change to one row of the members list, as an admin of the active workspace: change a member's role or jobs, remove
 * them, revoke an invitation, or replace its link (AIV-P1-205, the new link returned once). Each is authorised and
 * audited in the module; anyone else gets the 403 page.
 */
export async function manageMember(previous: ManageState, form: FormData): Promise<ManageState> {
  const failed: ManageState = { error: 'failed', done: previous.done, link: null };
  let link: InviteLink | null = null;
  const input = parseManageForm(form);
  if (!input) return failed;
  let result;
  try {
    const workspaces = getWorkspaces();
    result = await inActiveWorkspace(async (ctx) => {
      if (input.intent === 'role') {
        await workspaces.authorize(ctx, 'member.invite');
        return { workspaceId: ctx.workspaceId, actorUserId: ctx.userId };
      }
      if (input.intent === 'jobs') {
        await assertOwnJobs(ctx, input.jobIds);
        await workspaces.changeJobAccess(ctx, input.userId, input);
      } else if (input.intent === 'remove') await removeMember(ctx, input.userId);
      else if (input.intent === 'reissue') {
        const { invitation, token } = await workspaces.reissueInvitationLink(ctx, input.invitationId);
        const expiresAt = invitation.expiresAt.toISOString();
        link = { email: invitation.email, expiresAt, path: `/invite${inviteQuery(token)}` };
      } else await workspaces.revokeInvitation(ctx, input.invitationId);
      return null;
    });
    // changeRole opens its own transaction (it locks the members and re-checks the admin), so it runs after the
    // authorised context has closed, never holding a second connection inside it.
    // shortcut: a suspension landing between the two is not re-checked; give changeRole a ctx form when it next changes.
    if (result?.value && input.intent === 'role')
      await workspaces.changeRole({ ...result.value, targetUserId: input.userId, role: input.role });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof WorkspaceError && error.code === 'last_admin')
      return { error: 'lastAdmin', done: previous.done, link: null };
    logFailure('members-manage', error);
    return failed;
  }
  if (!result) forbidden();
  revalidatePath(MEMBERS);
  return { error: null, done: previous.done + 1, link };
}
