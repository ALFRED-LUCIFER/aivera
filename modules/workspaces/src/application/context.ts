import {
  allowedWhile,
  ForbiddenError,
  JOB_SCOPED_ROLES,
  PERMISSIONS,
  WorkspacePausedError,
  type Action,
  type JobResource,
} from '../domain/permissions.ts';
import { withDefaults } from '../domain/settings.ts';
import type { Member, Role, Workspace, WorkspaceStatus, WorkspaceType } from '../domain/workspace.ts';
import type { WorkspaceStore } from './workspaces.ts';

/**
 * What every server action, route handler and worker job runs with: one workspace, its scoped transaction, and the
 * workspace's status read in that transaction (`authorize` refuses new work unless it is active, AIV-P2-037).
 */
export type WorkspaceContext<Tx> = { userId: string; workspaceId: string; role: Role; status: WorkspaceStatus; tx: Tx };

/** The signed-in user, from the server-side session. */
export type Session = { userId: string };

/**
 * One of the signed-in user's active memberships, for the workspace switcher (AIV-P1-055), with whether ChatGPT and
 * Claude are on there (AIV-P1-227), so the MCP `list_workspaces` tool can say so.
 */
export type MyWorkspace = { id: string; name: string; type: WorkspaceType; role: Role; connectorEnabled: boolean };

/** Whether one of the member's job grants covers the job or its client (`grantsCover`, read in `ctx.tx`). */
export type JobGrants<Tx> = {
  covers(ctx: WorkspaceContext<Tx>, resource: JobResource): Promise<boolean>;
};

/** The user's active workspace, held server-side (ADR-009): the session cookie holds only the user id. */
export type ActiveWorkspaces = {
  /** The pointer checked against the user's active memberships, moved when stale, in one transaction (pickActiveWorkspace). */
  resolve(userId: string): Promise<string | null>;
  set(userId: string, workspaceId: string): Promise<void>;
  /** The user's active memberships, oldest first, through the named cross-workspace read (listOwnMemberships). */
  memberships(userId: string): Promise<{ workspaceId: string; role: Role }[]>;
};

export type ContextPorts<Tx> = {
  inWorkspace<T>(workspaceId: string, work: (store: WorkspaceStore, tx: Tx) => Promise<T>): Promise<T>;
  /** The store over a context's already-scoped transaction. */
  storeFor(tx: Tx): WorkspaceStore;
  grants: JobGrants<Tx>;
  active: ActiveWorkspaces;
};

export function contextUseCases<Tx>({ inWorkspace, storeFor, grants, active }: ContextPorts<Tx>) {
  return {
    /**
     * Runs `fn` in `workspaceId`'s scoped transaction, after checking in that same transaction that the user is an
     * active member. A user who is not (a forged id, a removed member) gets `ForbiddenError` and `fn` never runs.
     */
    withWorkspace<T>(session: Session, workspaceId: string, fn: (ctx: WorkspaceContext<Tx>) => Promise<T>): Promise<T> {
      return inWorkspace(workspaceId, async (store, tx) => {
        const member = await store.findMember(workspaceId, session.userId);
        if (member?.status !== 'active') throw new ForbiddenError();
        // Held until commit, so a suspension cannot land in the middle of this request's work.
        const workspace = await store.shareWorkspace(workspaceId);
        if (!workspace) throw new ForbiddenError();
        const scoped = JOB_SCOPED_ROLES.includes(member.role);
        await store.setJobScope(
          scoped ? 'granted' : 'all',
          scoped ? await store.listGrants(workspaceId, member.userId) : [],
        );
        return fn({ userId: session.userId, workspaceId, role: member.role, status: workspace.status, tx });
      });
    },

    /** The context's workspace, read in its checked transaction. */
    getWorkspace: (ctx: WorkspaceContext<Tx>): Promise<Workspace | null> =>
      storeFor(ctx.tx).findWorkspace(ctx.workspaceId),

    /** The context's members, read in its transaction, so no second pooled connection is taken (AIV-P2-061). */
    listMembers: (ctx: WorkspaceContext<Tx>): Promise<Member[]> => storeFor(ctx.tx).listMembers(ctx.workspaceId),

    /**
     * Throws `ForbiddenError` unless the context's role, and for job-scoped roles a job grant, allows `action`, and
     * `WorkspacePausedError` for anything but a read while the workspace is not active, so every action that
     * authorises (every server entry point, AGENTS.md 1.3) inherits the suspension check. `ctx` must come from
     * `withWorkspace`, which loaded the role and status in its transaction.
     */
    async authorize(ctx: WorkspaceContext<Tx>, action: Action, resource?: JobResource): Promise<void> {
      const permission = PERMISSIONS[action];
      if (!(permission.roles as readonly Role[]).includes(ctx.role)) throw new ForbiddenError();
      if (!allowedWhile(ctx.status, action)) throw new WorkspacePausedError(ctx.status);
      if (permission.scope === 'workspace' || !JOB_SCOPED_ROLES.includes(ctx.role)) return;
      // Fails closed: a job-scoped role with no job named is refused.
      if (!resource || !(await grants.covers(ctx, resource))) throw new ForbiddenError();
    },

    /**
     * Checked against the user's active memberships on every read (AIV-P2-060): a pointer to a workspace they no longer
     * belong to moves to their oldest other membership, or gives null (the no-workspace page) when they have none.
     */
    activeWorkspace: (userId: string): Promise<string | null> => active.resolve(userId),

    /**
     * The user's active memberships with each workspace's name and type, oldest first. The memberships come from the
     * named read keyed on the user; each name is read inside that workspace's own scope, never through a wider policy.
     */
    async listMyWorkspaces(userId: string): Promise<MyWorkspace[]> {
      const found = await Promise.all(
        (await active.memberships(userId)).map(({ workspaceId, role }) =>
          inWorkspace(workspaceId, async (store) => {
            const workspace = await store.findWorkspace(workspaceId);
            if (!workspace) return null;
            const { connectorEnabled } = withDefaults(await store.readSettings(workspaceId));
            return { id: workspace.id, name: workspace.name, type: workspace.type, role, connectorEnabled };
          }),
        ),
      );
      return found.filter((w) => w !== null);
    },

    /** Re-checks membership; a refused switch throws `ForbiddenError` and leaves the active workspace as it was. */
    async switchWorkspace(session: Session, workspaceId: string): Promise<void> {
      const member = await inWorkspace(workspaceId, (store) => store.findMember(workspaceId, session.userId));
      if (member?.status !== 'active') throw new ForbiddenError();
      await active.set(session.userId, workspaceId);
    },
  };
}
