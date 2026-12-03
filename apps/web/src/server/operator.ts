import type { QualitySignals } from '@credalent/assessment';
import { createQualitySignals } from '@credalent/assessment/composition';
import type { AuditContract, PlatformEntry, PlatformEntryQuery } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import type { Tx } from '@credalent/db';
import type {
  CatalogueEditor,
  CatalogueEditorView,
  CatalogueVersionDetail,
  DiscardDraftInput,
  DraftCompetencyInput,
  DraftEval,
  DraftHintInput,
  DraftJobTypeInput,
  DraftPackInput,
  DraftRegionInput,
  EvalRequestInput,
  JobCounts,
  PublishDraftInput,
  RetireEntryInput,
} from '@credalent/jobs';
import { SEED_ACTOR } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { createCatalogueEditor, createJobCounts } from '@credalent/jobs/composition';
import {
  STATUS_CHANGES,
  type AiBudgetConsole,
  type AiTokenUse,
  type DirectorySearch,
  type StatusChange,
  type WorkspaceDirectory,
  type WorkspaceSummary,
} from '@credalent/workspaces';
import { createAiBudgetConsole, createWorkspaceDirectory } from '@credalent/workspaces/composition';
import { forbidden, redirect } from 'next/navigation';
import type { VersionRow } from '@/features/ops/domain/catalogueHistory.ts';
import { cache } from 'react';
import type { DashboardReads } from '@/features/ops/domain/dashboard.ts';
import { qualitySince, type WorkspaceQuality } from '@/features/ops/domain/quality.ts';
import { getIdentity, getSessionUserId, sessionSignedInAsOperator } from './auth';
import { getDb } from './db';
import { env } from './env';
import { getJobs } from './jobs';
import { getNotifications } from './notifications';
import { getPlatformSettings } from './platformSettings';
import { getWorkspaces } from './workspace';

// The platformOperator policy (AIV-P2-035, ADR-012): the operator console at /ops is for the people who run Credalent,
// named in PLATFORM_OPERATOR_EMAILS. It is not a workspace role and grants nothing inside any workspace.

/**
 * Whether the identity user's stored email (verified and lower-case, ADR-009 point 4) is a configured operator. Read on
 * every call, never cached in the session, so an email removed from the list stops working on the next request.
 */
export async function isPlatformOperator(userId: string): Promise<boolean> {
  return (await operatorUser(userId)) !== null;
}

/** The identity user when they are a configured operator, else null: one read serves the check and the shell. */
async function operatorUser(userId: string) {
  const operators = env().platformOperators;
  // No list, an empty list or an invalid one: nobody is an operator (fails closed), and no database read is needed.
  if (operators.size === 0) return null;
  const user = await getIdentity().getUser(userId);
  return user !== null && operators.has(user.email) ? user : null;
}

/**
 * The policy every /ops page, layout, server action and route handler awaits before anything else (architecture-test
 * enforced). No session goes to sign-in and back to /ops; a signed-in non-operator gets the 403 page, or a 403 from an
 * action or route handler, and nothing of the console. Memoised for one request only (layout, page and metadata share
 * one check); every new request checks again.
 */
export const platformOperator = cache(async (): Promise<PlatformOperator> => {
  const userId = await getSessionUserId();
  // signInPath('/ops', '') as a literal, which typed routes accept; a deeper /ops path keeps its own return in the proxy.
  if (!userId) redirect('/sign-in?next=%2Fops');
  const user = await operatorUser(userId);
  if (!user) forbidden();
  // A session signed in before this person became an operator lacks the one-hour idle limit (AIV-P2-060): sign in again.
  if (!(await sessionSignedInAsOperator())) redirect('/sign-in?next=%2Fops');
  // AIV-P2-052: the operator's own name and email for the shell, from the same read; the email is the name when
  // there is no display name. Only ever the caller's own (ADR-012 point 1 keeps the list itself out of pages).
  return { userId, name: user.displayName?.trim() || user.email, email: user.email };
});

/** The signed-in operator: their opaque id, and their own name and email for the console shell. */
export type PlatformOperator = { userId: string; name: string; email: string };

let audit: AuditContract | undefined;
/** The audit module for operator actions: `recordPlatform`, and `record` inside the target workspace (ADR-012). */
export const getAudit = (): AuditContract => (audit ??= createAudit(getDb()));

let reads: { workspaces: WorkspaceDirectory; jobs: JobCounts; ai: AiBudgetConsole } | undefined;
// The console's metadata reads (ADR-012 point 6): only this file wires them to the pool (ops-metadata-contracts-only).
const opsReads = () =>
  (reads ??= {
    workspaces: createWorkspaceDirectory(getDb()),
    jobs: createJobCounts(getDb()),
    ai: createAiBudgetConsole(getDb(), getAudit()),
  });

/**
 * A workspace's platform facts with its job count and AI token use: metadata only, never a member or candidate
 * (ADR-012 point 7). `ai` is null when the usage store cannot be read ("Not yet available", AGENTS.md 1.7).
 */
type WorkspaceFacts = WorkspaceSummary & { jobs: number; ai: AiTokenUse | null };

// The UTC day on the server's clock, the same day the AI client charges (packages/ai client.ts).
const utcToday = () => new Date().toISOString().slice(0, 10);

const withFacts = async (summary: WorkspaceSummary, aiDays: number): Promise<WorkspaceFacts> => {
  const [jobs, ai] = await Promise.all([
    opsReads().jobs.countJobs(summary.id),
    opsReads()
      .ai.usage(summary.id, utcToday(), aiDays)
      .catch((error: unknown) => {
        // The error type only: a database error can quote parameters (AGENTS.md 1.2).
        log.warn(
          { area: 'ops', 'error.type': error instanceof Error ? error.name : 'unknown' },
          'ai usage unavailable',
        );
        return null;
      }),
  ]);
  return { ...summary, jobs, ai };
};

/** One page of the workspaces list, with today's AI tokens. Checks the policy itself too, so no caller can skip it. */
export async function listWorkspaceFacts(
  search: DirectorySearch,
  sort?: 'ai',
): Promise<{ total: number; rows: WorkspaceFacts[] }> {
  await platformOperator();
  if (sort === 'ai') {
    // shortcut: sorting by today's AI tokens reads every matching workspace's usage before paging (ADR-012 point 6);
    // fine up to a few hundred workspaces, upgrade with aivera_ops.
    const { total, summaries } = await opsReads().workspaces.listSummaries({
      ...search,
      offset: 0,
      limit: Number.MAX_SAFE_INTEGER,
    });
    const rows = await Promise.all(summaries.map((summary) => withFacts(summary, 1)));
    const tokens = (row: WorkspaceFacts) => row.ai?.days[0]?.tokens ?? -1;
    const sorted = rows.toSorted((a, b) => tokens(b) - tokens(a));
    return { total, rows: sorted.slice(search.offset, search.offset + search.limit) };
  }
  const { total, summaries } = await opsReads().workspaces.listSummaries(search);
  return { total, rows: await Promise.all(summaries.map((summary) => withFacts(summary, 1))) };
}

/** One workspace's facts with its last 7 UTC days of AI tokens, or null when there is none. Checks the policy too. */
export async function getWorkspaceFacts(workspaceId: string): Promise<WorkspaceFacts | null> {
  await platformOperator();
  const summary = await opsReads().workspaces.getSummary(workspaceId);
  return summary && withFacts(summary, 7);
}

/**
 * Sets a workspace's daily AI budget (null: the platform default), audited with the operator from the session in the
 * platform log and the workspace's (AIV-P2-038). Checks the policy itself too. Input is validated by the caller.
 */
export async function setWorkspaceAiBudget(input: {
  workspaceId: string;
  dailyBudget: number | null;
  reason: string;
}): Promise<void> {
  const { userId } = await platformOperator();
  await opsReads().ai.setDailyBudget({ operatorId: userId, ...input });
}

type OperatorActionName = (typeof STATUS_CHANGES)[StatusChange]['action'] | 'ai_budget.changed';
const OPERATOR_ACTIONS: readonly string[] = [
  ...Object.values(STATUS_CHANGES).map((c) => c.action),
  'ai_budget.changed',
];
const isOperatorAction = (action: string): action is OperatorActionName => OPERATOR_ACTIONS.includes(action);

/** An operator's action on a workspace, as its detail page lists it: what, when and the operator's reason. */
export type OperatorAction = { action: OperatorActionName; occurredAt: Date; reason: string | null };

/**
 * The status and AI budget changes operators made to a workspace, oldest first, from its own audit log (`listOperatorEntries`, read
 * inside withWorkspace(<it>) as the app role, ADR-012 points 6 and 8). Never a member's entry. Checks the policy too.
 */
export async function listOperatorActions(workspaceId: string): Promise<OperatorAction[]> {
  await platformOperator();
  const entries = await getAudit().listOperatorEntries(workspaceId);
  return entries.flatMap(({ action, occurredAt, note }) =>
    isOperatorAction(action) ? [{ action, occurredAt, reason: note }] : [],
  );
}

/**
 * Suspends or reactivates a workspace (AIV-P2-037), or approves or rejects one waiting for approval (AIV-P2-039), as the
 * signed-in operator: through the workspaces contract inside withWorkspace(<it>), with its public listings hidden or
 * shown, or the creator's email queued, in the same transaction, and audited in both logs. Checks the policy itself too.
 * Throws `WorkspaceError` from the contract.
 */
export async function applyStatusChange(workspaceId: string, change: StatusChange, reason: string) {
  const operator = await platformOperator();
  // Approve and reject touch no listing: a workspace waiting for approval could never publish one.
  const pause = change === 'suspend' ? true : change === 'reactivate' ? false : null;
  await getWorkspaces().changeStatus(
    { operatorId: operator.userId, workspaceId, change, reason },
    pause === null
      ? await decisionEmail(workspaceId, change, reason, operator)
      : (tx) => getJobs().pausePublicListings(tx, workspaceId, pause),
  );
}

/**
 * "Your Credalent workspace is approved" or "… was not approved" (with the reason) to the creator, from the operator,
 * queued in the decision's transaction, so none is sent unless it commits. Undefined where sending is off (the pilot,
 * AIV-P1-165: the operator emails the creator by hand, docs/runbooks/operator-console.md), or when the workspace is no
 * longer waiting (the change then refuses it) or has no creator. Read before the transaction, which holds a connection.
 */
async function decisionEmail(
  workspaceId: string,
  change: StatusChange,
  reason: string,
  operator: PlatformOperator,
): Promise<((tx: Tx) => Promise<void>) | undefined> {
  const email = getNotifications();
  if (!email) return undefined;
  // shortcut: reads every pending workspace to find one, as listPending does; fine while a handful wait. Add a
  // single-workspace creator read to the directory when the queue grows.
  const pending = (await opsReads().workspaces.listPending()).find((p) => p.summary.id === workspaceId);
  if (!pending) return undefined;
  const creator = pending.creatorUserId ? await getIdentity().getUser(pending.creatorUserId) : null;
  if (!creator) {
    // The opaque id only, so the operator can tell the creator by hand (AGENTS.md 1.2).
    log.warn({ area: 'ops', 'workspace.id': workspaceId }, 'decision email not queued: no creator');
    return undefined;
  }
  // Not senderFor: that reads a member in a workspace context, and the operator is not a member of this workspace.
  const sender = {
    name: operator.name,
    shortName: operator.name.split(' ')[0] ?? operator.name,
    email: operator.email,
    workspace: pending.summary.name,
  };
  // A workspace leaves pending_approval once, so its id names the one decision that caused the email.
  const common = { to: creator.email, causedBy: workspaceId, sender };
  return async (tx) => {
    await email.notifications.queueEmail(
      { tx, workspaceId },
      change === 'approve'
        ? { ...common, template: 'workspace-approved', data: { link: `${email.origin}/app` } }
        : { ...common, template: 'workspace-rejected', data: { reason } },
    );
  };
}

/** A workspace waiting for approval with its creator's email (a recruiter's, so the operator can contact them). */
export type PendingApprovalFacts = Pick<WorkspaceSummary, 'id' | 'name' | 'type' | 'createdAt'> & {
  creatorEmail: string | null;
};

/**
 * Workspaces waiting for approval, oldest first (AIV-P2-039): metadata and the creator's email, never a member list or
 * candidate data. Checks the policy itself too.
 */
export async function listPendingApprovals(): Promise<PendingApprovalFacts[]> {
  await platformOperator();
  const pending = await opsReads().workspaces.listPending();
  return Promise.all(
    pending.map(async ({ summary: { id, name, type, createdAt }, creatorUserId }) => ({
      id,
      name,
      type,
      createdAt,
      creatorEmail: creatorUserId ? ((await getIdentity().getUser(creatorUserId))?.email ?? null) : null,
    })),
  );
}

const failed = (read: string) => (error: unknown) => {
  // The error type only: a database error can quote parameters (AGENTS.md 1.2).
  log.warn(
    { area: 'ops', read, 'error.type': error instanceof Error ? error.name : 'unknown' },
    'dashboard read failed',
  );
  return null;
};

/**
 * The console home's reads (AIV-P2-051): each workspace's status and today's AI tokens, each in its own
 * withWorkspace(<it>) through the named contracts (ADR-012 point 6), and the catalogue version with its open draft's
 * last save and eval state. Only ids, numbers, times and states come back; a failed read is null so only its tile shows the error. Checks the policy itself too.
 */
export async function dashboardReads(): Promise<DashboardReads> {
  await platformOperator();
  const statuses = opsReads().workspaces.listStatuses();
  const today = utcToday();
  const [workspaces, ai, catalogue] = await Promise.all([
    statuses.catch(failed('workspaces')),
    statuses.then((all) => Promise.all(all.map(({ id }) => opsReads().ai.usage(id, today, 1)))).catch(failed('ai')),
    Promise.all([catalogueEditor().getEditor(), catalogueEditor().getDraftEval()])
      .then(([{ published, draft }, state]) => ({
        version: published.version,
        draft: draft && { editedAt: draft.revisedAt, eval: state?.status ?? 'not_run' },
      }))
      .catch(failed('catalogue')),
  ]);
  return { workspaces, ai, catalogue };
}

let quality: QualitySignals | undefined;

/**
 * Every workspace's AI quality signals over the last 30 days, for /ops/quality (AIV-P1-127): verdict and interview
 * outcome counts only, each workspace read in its own withWorkspace(<it>) as the app role (ADR-012 point 6), with its
 * name. Never a candidate, member, job or competency. Checks the policy itself too.
 */
export async function qualityReads(now = new Date()): Promise<WorkspaceQuality[]> {
  await platformOperator();
  const signals = (quality ??= createQualitySignals(getDb()));
  // shortcut: reads every workspace, as the AI sort of the workspaces list does; fine up to a few hundred (ADR-012
  // point 6), upgrade with aivera_ops.
  const { summaries } = await opsReads().workspaces.listSummaries({
    query: '',
    offset: 0,
    limit: Number.MAX_SAFE_INTEGER,
  });
  const since = qualitySince(now);
  return Promise.all(summaries.map(async ({ id, name }) => ({ id, name, counts: await signals.countsFor(id, since) })));
}

let editor: CatalogueEditor | undefined;
// The catalogue editor (AIV-P2-045, ADR-013 point 15): only this file calls its writes (operator-only-writes).
const catalogueEditor = () => (editor ??= createCatalogueEditor(getDb(), getAudit()));

/** The latest published catalogue and the open draft, for /ops/catalogue. Checks the policy itself too. */
export async function catalogueEditorView(): Promise<CatalogueEditorView> {
  await platformOperator();
  return catalogueEditor().getEditor();
}

/**
 * The catalogue draft's writes as the signed-in operator (AIV-P2-045): the operator id comes from the session, the
 * input is validated again by the jobs module, and each is audited in the platform log. Each checks the policy too.
 * Throws `CatalogueError` from the contract.
 */
export async function openCatalogueDraft(): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().openDraft(userId);
}

export async function saveCataloguePack(input: DraftPackInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().saveDraftPack(userId, input);
}

export async function saveCatalogueCompetency(input: DraftCompetencyInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().saveDraftCompetency(userId, input);
}

export async function saveCatalogueHint(input: DraftHintInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().saveDraftHint(userId, input);
}

export async function saveCatalogueRegion(input: DraftRegionInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().saveDraftRegion(userId, input);
}

export async function saveCatalogueJobType(input: DraftJobTypeInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().saveDraftJobType(userId, input);
}

export async function retireCatalogueEntry(input: RetireEntryInput): Promise<'retired' | 'removed'> {
  const { userId } = await platformOperator();
  return catalogueEditor().retireDraftEntry(userId, input);
}

/** The open draft's eval state (AIV-P2-048), null with no draft. Checks the policy itself too. */
export async function catalogueDraftEval(): Promise<DraftEval | null> {
  await platformOperator();
  return catalogueEditor().getDraftEval();
}

/** "Run the eval" on the draft as the signed-in operator (AIV-P2-048), audited. Throws `CatalogueError`. */
export async function requestCatalogueEval(input: EvalRequestInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().requestEval(userId, input);
}

/**
 * "Publish version N" as the signed-in operator (AIV-P2-049): the module re-checks the eval on the locked draft. Throws
 * `CatalogueError`.
 */
export async function publishCatalogueDraft(input: PublishDraftInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().publishDraft(userId, input);
}

/** "Discard draft" as the signed-in operator (AIV-P2-049), audited. Throws `CatalogueError`. */
export async function discardCatalogueDraft(input: DiscardDraftInput): Promise<void> {
  const { userId } = await platformOperator();
  await catalogueEditor().discardDraft(userId, input);
}

/** A version's publisher by display name, or email when they have none; null for the seed or an unknown id. */
const publisherName = async (publishedBy: string) => (publishedBy === SEED_ACTOR ? null : nameOf(publishedBy));

/** A user's display name, or their email when they have none; null for an unknown id. Callers check the policy. */
const nameOf = async (userId: string) => {
  const user = await getIdentity().getUser(userId);
  return user ? user.displayName?.trim() || user.email : null;
};

/**
 * One page of published catalogue versions, newest first, with each publisher's name (AIV-P2-050). Platform metadata
 * only; read-only. Checks the policy itself too. A `ZodError` for a page that is not a positive integer.
 */
export async function listCatalogueVersions(page: number): Promise<{ total: number; rows: VersionRow[] }> {
  await platformOperator();
  const { total, rows } = await catalogueEditor().listVersions(page);
  return {
    total,
    rows: await Promise.all(rows.map(async (row) => ({ ...row, publisherName: await publisherName(row.publishedBy) }))),
  };
}

/** Published catalogue version `version` with its diff, or null when none has it (AIV-P2-050). Checks the policy too. */
export async function getCatalogueVersion(
  version: number,
): Promise<(Omit<CatalogueVersionDetail, 'summary'> & { summary: VersionRow }) | null> {
  await platformOperator();
  const detail = await catalogueEditor().getVersion(version);
  return (
    detail && {
      ...detail,
      summary: { ...detail.summary, publisherName: await publisherName(detail.summary.publishedBy) },
    }
  );
}

/**
 * Another operator's display name, or their email when they have none, for "Theo Platform changed this draft."; null
 * for an unknown id. Only ever one operator, never a list (ADR-012 point 1). Checks the policy too.
 */
export async function operatorName(userId: string): Promise<string | null> {
  await platformOperator();
  return nameOf(userId);
}

/** Whether new sign-ups wait for approval, for the approvals page. Checks the policy itself too. */
export async function approvalRequired(): Promise<boolean> {
  await platformOperator();
  return getPlatformSettings().approvalRequired();
}

/** Turns the approval switch on or off as the signed-in operator, audited in the platform log (AIV-P2-039). */
export async function setApprovalRequired(required: boolean, reason: string): Promise<void> {
  const { userId } = await platformOperator();
  await getPlatformSettings().setApprovalRequired({ operatorId: userId, required, reason });
}

/** A platform audit entry with its operator's display name, or null when they have none (AIV-P2-054). */
export type PlatformAuditRow = PlatformEntry & { operatorName: string | null };

// shortcut: the operator filter lists who acted in the newest 500 entries (10 reads of 50); an operator whose last
// action is older is still shown in rows and reachable by URL. Add a distinct-actors read to the audit function when
// the log outgrows it.
const OPERATOR_SCAN_PAGES = 10;

/**
 * One page of the platform audit log (AIV-P2-054, ADR-012 point 8), newest first, with each operator's display name by
 * opaque id (never an email), and the operators who appear in the log for the filter. Only platform columns, never
 * candidate data; reading the log is not itself audited. Checks the policy itself too. Throws a ZodError for bad input.
 */
export async function listPlatformAudit(query: PlatformEntryQuery): Promise<{
  rows: PlatformAuditRow[];
  nextCursor: string | null;
  operators: { id: string; name: string }[];
}> {
  await platformOperator();
  const scanOperators = async () => {
    const ids = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < OPERATOR_SCAN_PAGES; page++) {
      const result = await getAudit().listPlatformEntries(cursor ? { cursor } : {});
      for (const entry of result.entries) ids.add(entry.actorId);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return ids;
  };
  const [page, actorIds] = await Promise.all([getAudit().listPlatformEntries(query), scanOperators()]);
  if (query.actorId) actorIds.add(query.actorId);
  for (const entry of page.entries) actorIds.add(entry.actorId);
  const names = new Map(
    await Promise.all(
      [...actorIds].map(async (id) => [id, (await getIdentity().getUser(id))?.displayName?.trim() || null] as const),
    ),
  );
  return {
    rows: page.entries.map((entry) => ({ ...entry, operatorName: names.get(entry.actorId) ?? null })),
    nextCursor: page.nextCursor,
    operators: [...names]
      .flatMap(([id, name]) => (name ? [{ id, name }] : []))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}
