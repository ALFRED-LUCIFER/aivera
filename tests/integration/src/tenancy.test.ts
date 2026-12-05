import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import type { CandidatesContract } from '@credalent/candidates';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import type { AssessmentContract } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import type { IntakeContract } from '@credalent/intake';
import { applicationRecords, createIntake, findApplication } from '@credalent/intake/composition';
import type { InterviewsContract } from '@credalent/interviews';
import { createInterviews } from '@credalent/interviews/composition';
import { receiveConfirmed } from './confirmedBatch.ts';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence, createEvidenceRecords } from '@credalent/evidence/composition';
import type { JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createFiles, type BlobStore } from '@credalent/files/composition';
import { createNotifications } from '@credalent/notifications/composition';
import { createDb, DbQueryError, withCandidateAccount, withWorkspace, type Db, type Tx } from '@credalent/db';
import type { DecisionsContract } from '@credalent/decisions';
import { createDecisions } from '@credalent/decisions/composition';
import { ForbiddenError, WorkspaceError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createAiTokenBudget, createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P0-012: the cross-workspace leak suite (ADR-005, AGENTS.md 1.4 and 3.4). It discovers every table from the
// catalogue, so a table added by any module later is checked with no edit here. Synthetic cast only (personas.md).

/** Tables without workspace row-level security, each with the reason it is not workspace-owned. */
const GLOBAL_TABLES: Record<string, string> = {
  'identity.user': 'A person signs in before choosing a workspace, and one user belongs to many (ADR-009).',
  'identity.sign_in_method': 'Belongs to identity.user: read at sign-in, before any workspace is open (ADR-009).',
  'identity.oauth_grant':
    "Belongs to identity.user: an MCP client's grant is the person's own, made before any workspace is chosen; each MCP call is checked against a workspace (AIV-P1-224, AIV-P1-226).",
  'identity.oauth_refresh_token':
    'Belongs to identity.oauth_grant: hashes of its refresh tokens, deleted with it; no workspace data (AIV-P1-225).',
  'identity.oauth_client':
    'A dynamically registered MCP client: an opaque id and allowlisted host callbacks, no person or workspace (AIV-P1-225).',
  'workspaces.active_workspace':
    'Keyed on the user and read before any workspace is open; two opaque ids, membership re-checked per request.',
  'workspaces.directory':
    'The operator console lists workspaces from it (ADR-012): workspace id and created date only, nothing a tenant wrote.',
  'audit.platform_entry':
    'What Credalent operators did, outside any workspace (ADR-012); aivera_app may only insert, never read it.',
  'ops.platform_setting':
    'One row of platform settings the operators change (ADR-012 point 9, AIV-P2-039): no tenant data, no personal data.',
  // SAFETY: mutation check: removed 'regional_hint' from this list -> the forced-RLS test failed (named jobs.catalogue_regional_hint)
  ...Object.fromEntries(
    ['version', 'job_type', 'region', 'pack', 'pack_competency', 'regional_hint'].map((t) => [
      `jobs.catalogue_${t}`,
      'The catalogue every workspace is offered (ADR-013 point 2): no workspace or candidate data, no personal data; its actors are opaque operator ids or system:seed.',
    ]),
  ),
  'jobs.catalogue_eval_run':
    'AI eval runs on a catalogue draft (AIV-P2-048): golden-case ids, rates and opaque operator ids; no workspace data.',
};
/**
 * The only permissive policies allowed that do not compare with app.workspace_id: read-only, for the aivera_public role
 * alone, on the candidate site's public projection (AIV-P3-002) and the upload portal's link lookup by hash (AIV-P1-041,
 * column grants in evidence grants.sql). Each must match its expression exactly.
 */
const PUBLIC_READ: Record<string, { name: string; qual: string }> = {
  'jobs.public_job': { name: 'public_job_public_read', qual: "(CURRENT_USER = 'aivera_public'::name)" },
  // Only the row whose hash the lookup set: aivera_public can never list the links.
  'evidence.portal_token': {
    name: 'portal_token_public_read',
    qual: "((CURRENT_USER = 'aivera_public'::name) AND (token_hash = NULLIF(current_setting('app.portal_token_hash'::text, true), ''::text)))",
  },
  // The client shortlist link's lookup by hash (AIV-P2-013, column grants in decisions grants.sql): only that row.
  'decisions.pack_share': {
    name: 'pack_share_public_read',
    qual: "((CURRENT_USER = 'aivera_public'::name) AND (token_hash = NULLIF(current_setting('app.pack_share_token_hash'::text, true), ''::text)))",
  },
};
/**
 * The one platform reader (ADR-005 point 4, AIV-P0-014): the outbox relay's policies, on `<schema>.outbox` tables only
 * and for the role aivera_relay only, which has no grant on any other table (tests/integration/src/outbox.test.ts).
 */
const isRelayPolicy = (p: { table: string; name: string; cmd: string; roles: string[] }) =>
  p.table.endsWith('.outbox') &&
  ((p.name === 'outbox_relay_read' && p.cmd === 'SELECT') || (p.name === 'outbox_relay_mark' && p.cmd === 'UPDATE')) &&
  p.roles.join() === 'aivera_relay';

/**
 * The ACS delivery-report webhook's policies (AIV-P0-017): on notifications.message only, for aivera_app, reaching the
 * one row whose provider id the transaction names. Expression matched exactly (tests/integration/src/notifications.test.ts).
 */
const PROVIDER_ID_EXPR =
  "(provider_message_id = NULLIF(current_setting('app.provider_message_id'::text, true), ''::text))";
const isDeliveryReportPolicy = (p: {
  table: string;
  name: string;
  cmd: string;
  roles: string[];
  qual: string | null;
}) =>
  p.table === 'notifications.message' &&
  ((p.name === 'message_delivery_report_read' && p.cmd === 'SELECT') ||
    (p.name === 'message_delivery_report_mark' && p.cmd === 'UPDATE')) &&
  p.roles.join() === 'aivera_app' &&
  p.qual === PROVIDER_ID_EXPR;

/**
 * The one named read of a person's own memberships across workspaces (ADR-005 point 4, AIV-P2-060): read-only, on
 * workspaces.member only, for aivera_app, reaching the rows of the user the transaction names in `app.user_id`
 * (tests/integration/src/workspaces.test.ts). Expression matched exactly.
 */
const isOwnMembershipPolicy = (p: { table: string; name: string; cmd: string; roles: string[]; qual: string | null }) =>
  p.table === 'workspaces.member' &&
  p.name === 'member_own_read' &&
  p.cmd === 'SELECT' &&
  p.roles.join() === 'aivera_app' &&
  p.qual === tenantExpr('user_id', 'app.user_id');

/**
 * Tables a candidate account may own instead of a workspace (ADR-009): a row's workspace_id is null exactly when its
 * account column is set (a check constraint, tests/integration/src/files.test.ts). Their one extra permissive policy
 * must be the account policy on that column, exactly as `candidateAccountPolicy` generates it.
 */
const ACCOUNT_OWNED: Record<string, string> = { 'files.file': 'candidate_account_id' };

/** Tables whose tenant key is not `workspace_id`. */
const TENANT_KEY: Record<string, string> = { 'workspaces.workspace': 'id' };
/**
 * The candidate's own tables (ADR-009), each with its account key. They belong to a person, not a workspace, so they
 * are checked for the `app.candidate_account_id` policy instead of the workspace one. A table in the schema that is
 * missing here is a violation, never skipped. Row isolation between two accounts: candidate-accounts.test.ts.
 */
const ACCOUNT_SCHEMA = 'candidate_accounts';
const ACCOUNT_TABLES: Record<string, string> = {
  'candidate_accounts.account': 'identity_user_id',
  'candidate_accounts.profile': 'account_id',
  'candidate_accounts.consent': 'account_id',
  'candidate_accounts.workspace_link': 'account_id',
  'candidate_accounts.outbox': 'candidate_account_id',
};
const isAccountTable = (table: string) => table.startsWith(`${ACCOUNT_SCHEMA}.`);

type Setting = 'app.workspace_id' | 'app.candidate_account_id' | 'app.user_id';
/** The expression every policy must use, exactly as PostgreSQL prints the one `tenantPolicy` (or `candidateAccountPolicy`) generates. */
const tenantExpr = (column: string, setting: Setting = 'app.workspace_id') =>
  `(${column} = (NULLIF(current_setting('${setting}'::text, true), ''::text))::uuid)`;

type Table = {
  name: string;
  kind: string;
  appOwns: boolean;
  invoker: boolean;
  rls: boolean;
  forced: boolean;
  hasWorkspaceId: boolean;
};
type Policy = {
  table: string;
  name: string;
  permissive: string;
  roles: string[];
  cmd: string;
  qual: string | null;
  check: string | null;
};

/**
 * Every application relation (tables, views, materialized views, foreign tables): all schemas except PostgreSQL's
 * own and the migrations journals.
 */
const listTables = async (db: Db | Tx) => [
  ...(await db.execute<Table>(sql`
    select n.nspname || '.' || c.relname as name, c.relkind::text as kind,
      pg_has_role('aivera_app', c.relowner, 'MEMBER') as "appOwns",
      coalesce('security_invoker=true' = any (c.reloptions), false) as invoker,
      c.relrowsecurity as rls, c.relforcerowsecurity as forced,
      exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
        as "hasWorkspaceId"
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname not in ('information_schema', 'migrations')
      and n.nspname !~ '^pg_'
    order by name`)),
];

const tenantTables = (tables: Table[]) =>
  tables.filter((t) => ['r', 'p'].includes(t.kind) && !(t.name in GLOBAL_TABLES) && !isAccountTable(t.name));
const keyOf = (table: string) => TENANT_KEY[table] ?? 'workspace_id';

/** Every way a table breaks workspace isolation, as "schema.table: reason". Empty when isolation holds. */
async function isolationViolations(db: Db | Tx): Promise<string[]> {
  const tables = await listTables(db);
  const policies = [
    ...(await db.execute<Policy>(sql`
      select schemaname || '.' || tablename as table, policyname as name, permissive, roles::text[] as roles, cmd,
        qual, with_check as check
      from pg_policies`)),
  ];
  const violations: string[] = [];
  for (const t of tables) {
    if (t.appOwns)
      violations.push(
        `${t.name}: owned by aivera_app or a role it belongs to, which can switch its row-level security off`,
      );
    if (t.name in GLOBAL_TABLES) continue;
    // A view reads as its owner unless security_invoker is set; matviews and foreign tables have no RLS at all.
    if (t.kind === 'v') {
      if (!t.invoker) violations.push(`${t.name}: view without security_invoker=true bypasses row-level security`);
      continue;
    }
    if (t.kind === 'm' || t.kind === 'f') {
      violations.push(`${t.name}: materialized views and foreign tables have no row-level security`);
      continue;
    }
    const account = isAccountTable(t.name);
    if (account && !(t.name in ACCOUNT_TABLES)) {
      violations.push(`${t.name}: not in ACCOUNT_TABLES (add it with its account key)`);
      continue;
    }
    if (!account && !t.hasWorkspaceId && !(t.name in TENANT_KEY)) {
      violations.push(`${t.name}: no workspace_id column (add one, or list it in GLOBAL_TABLES with the reason)`);
      continue;
    }
    if (!t.rls) violations.push(`${t.name}: row-level security not enabled`);
    if (!t.forced) violations.push(`${t.name}: row-level security not forced`);
    const [key, setting]: [string, Setting] = account
      ? [ACCOUNT_TABLES[t.name] ?? '', 'app.candidate_account_id']
      : [keyOf(t.name), 'app.workspace_id'];
    const expected = tenantExpr(key, setting);
    const permissive = policies.filter((p) => p.table === t.name && p.permissive === 'PERMISSIVE');
    const isTenant = (p: Policy) => p.qual === expected && p.check === expected;
    if (!permissive.some((p) => isTenant(p) && p.cmd === 'ALL' && p.roles.join() === 'public'))
      violations.push(`${t.name}: no policy comparing ${key} with current_setting('${setting}')`);
    // Permissive policies are OR-ed, so any looser one opens the table to other workspaces. Restrictive ones (the jobs
    // job_scope policies) are AND-ed and only narrow access, so they are allowed.
    const accountOwner = ACCOUNT_OWNED[t.name];
    const isAccountOwner = (p: Policy) =>
      accountOwner !== undefined &&
      p.qual === tenantExpr(accountOwner, 'app.candidate_account_id') &&
      p.check === p.qual &&
      p.cmd === 'ALL' &&
      p.roles.join() === 'public';
    const isPublicRead = (p: Policy) =>
      PUBLIC_READ[t.name]?.name === p.name && PUBLIC_READ[t.name]?.qual === p.qual && p.cmd === 'SELECT';
    for (const loose of permissive.filter(
      (p) =>
        !isTenant(p) &&
        !isPublicRead(p) &&
        !isRelayPolicy(p) &&
        !isDeliveryReportPolicy(p) &&
        !isAccountOwner(p) &&
        !isOwnMembershipPolicy(p),
    ))
      violations.push(`${t.name}: permissive policy ${loose.name} does not compare with ${setting}`);
  }
  return violations;
}

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const OMAR = '0190d4a2-0000-7000-8000-00000000a1e2'; // Omar Agency, W2's admin only
const LINA = '0190d4a2-0000-7000-8000-0000000011aa';
const NOW = new Date('2026-11-18T09:00:00.000Z');
const ACCOUNT = '0190d4a2-0000-7000-8000-0000000ca0a1';
const unused = () => Promise.reject(new Error('not used by the tenancy suite'));
const stubBlobs: BlobStore = {
  uploadUrl: async (path) => `https://storage.credalent.example/${path}?sig=test`,
  readUrl: async (path) => `https://storage.credalent.example/${path}?sig=test`,
  read: unused,
  write: unused,
  delete: unused,
};

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;

type Modules = {
  workspaces: WorkspacesContract;
  candidates: CandidatesContract;
  evidence: EvidenceContract;
  assessment: AssessmentContract;
  jobs: JobsContract;
  intake: IntakeContract;
  interviews: InterviewsContract;
  decisions: DecisionsContract;
  audit: AuditContract;
};
const modulesOn = (db: Db): Modules => {
  const audit = createAudit(db);
  const workspaces = createWorkspaces(db, audit);
  const candidates = createCandidates(workspaces, () => NOW, {
    audit,
    applications: applicationRecords,
    evidence: createEvidenceRecords(() => NOW),
  });
  const jobs = createJobs(workspaces, audit, () => NOW);
  const assessment = createAssessment(workspaces, audit, jobs, () => NOW);
  return {
    audit,
    workspaces,
    candidates,
    evidence: createEvidence(workspaces, audit, () => NOW),
    assessment,
    decisions: createDecisions(workspaces, jobs, assessment, audit, () => NOW),
    jobs,
    intake: createIntake(workspaces, candidates, jobs, displayNamesInWorkspace, audit, () => NOW),
    interviews: createInterviews(
      workspaces,
      jobs,
      createApprovedRubricReads().approvedRubric,
      findApplication,
      () => NOW,
    ),
  };
};

type Seeded = {
  workspaceId: string;
  personId: string;
  clientId: string;
  grantId: string;
  jobId: string;
  rubricId: string;
  requestId: string;
};
let w1: Seeded;
let w2: Seeded;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

/**
 * One workspace with a member, an agency client, a job with a rubric, a job grant, a candidate and audit entries,
 * through the contracts. A new tenant table needs a line here (the per-table check says so).
 */
async function seed(
  { workspaces, candidates, evidence, assessment, jobs, intake, interviews, decisions }: Modules,
  name: string,
  creator: string,
  person: string,
): Promise<Seeded> {
  const { id: workspaceId } = await workspaces.createWorkspace({
    name,
    company: name,
    hiringFocus: 'AI and LLM engineering',
    synthetic: true,
    creatorUserId: creator,
  });
  // Inviting is not built yet (AIV-P1-003), so the interviewer is added directly, as other suites do.
  await withWorkspace(app, workspaceId, (tx) =>
    tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status)
      values (${workspaceId}, ${LINA}, 'interviewer', 'active')`),
  );
  await createAiTokenBudget(app).add(workspaceId, '2026-11-18', 1_500);
  // An indexed chunk (search.chunk, AIV-P0-030), written as indexDocument does after embedding.
  await withWorkspace(app, workspaceId, (tx) =>
    tx.execute(sql`insert into search.chunk (id, workspace_id, owner_module, owner_id, chunk_index, start_offset,
      end_offset, text_hash, embedding, created_at) values (gen_random_uuid(), ${workspaceId}, 'evidence',
      gen_random_uuid(), 0, 0, 42, 'hash', array_fill(0.1, array[3072])::halfvec, now())`),
  );
  return workspaces.withWorkspace({ userId: creator }, workspaceId, async (ctx) => {
    await workspaces.setWorkspaceType(ctx, 'agency');
    await workspaces.updateSettings(ctx, { clientShareLinkDays: 7 });
    await workspaces.saveBranding(ctx, { name, accent: 'teal', logoFileId: null });
    const client = await workspaces.addClient(ctx, `${name} client`);
    const job = await jobs.createJob(ctx, {
      title: 'Senior AI Engineer',
      jobType: 'ai_llm_engineering',
      description: 'Senior AI Engineer, synthetic demo job.',
      synthetic: true,
    });
    const rubric = await jobs.saveRubric(ctx, job.id, {
      successStatement: 'Ships reliable work.',
      competencies: [
        {
          name: 'Evaluation design',
          evidenceExpected: 'A repository or a document',
          weightPercent: 100,
          levelNeeded: 4,
          type: 'mandatory',
          origin: 'from_description',
        },
      ],
    });
    // Approved, so the cross-workspace getApprovedRubric check has a real rubric to miss.
    await jobs.submitRubric(ctx, rubric.id);
    await jobs.approveRubric(ctx, rubric.id);
    // Published, so the candidate site's read model (jobs.public_job, AIV-P3-002) has a row to leak.
    await jobs.publishJob(ctx, job.id, { publicDescriptor: 'A synthetic employer' });
    await workspaces.grantJobAccess(ctx, { userId: LINA, jobId: job.id });
    const [grant] = await workspaces.listJobGrants(ctx);
    // An open invitation (workspaces.invitation, AIV-P1-003).
    await workspaces.inviteMember(ctx, {
      email: 'huda@example.com',
      role: 'interviewer',
      title: null,
      jobIds: [job.id],
      clientIds: [],
    });
    // An application under a confirmed batch (intake.application, .application_source and .import_batches, AIV-P1-017, AIV-P1-104); it finds or creates the person.
    const { personId, applicationId } = await receiveConfirmed(intake, ctx, {
      jobId: job.id,
      person: {
        displayName: person,
        identifiers: [{ type: 'email', value: `${person.toLowerCase().replaceAll(' ', '.')}@example.com` }],
        synthetic: true,
      },
      source: 'email',
    });
    // A sheet import waiting for the worker (intake.sheet_imports, AIV-P1-103); the file id is opaque to intake.
    await intake.startSheetImport(ctx, { jobId: job.id, fileId: crypto.randomUUID() });
    // A CV upload link (intake.upload_links, AIV-P1-231) and a connector write's preview
    // (workspaces.connector_confirmations, AIV-P1-230), as the MCP tools issue them.
    await intake.issueUploadLink(ctx, job.id);
    await workspaces.prepareConfirmation(ctx, 'create_job_draft', { title: 'Platform Engineer' });
    // A Round 1 interview with a time, so its InterviewScheduled.v1 is in the outbox (interviews.*, AIV-P2-001).
    const approved = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
    const { interviewId } = await interviews.createInterview(ctx, {
      applicationId,
      round: 1,
      interviewerUserId: creator,
      scheduledAt: NOW,
      competencyIds: approved?.competencies.map((c) => c.id) ?? [],
    });
    // The workspace's default interview rounds (interviews.round_plans, AIV-P2-095).
    await interviews.saveRoundPlan(ctx, null, [
      { name: 'Screen', format: 'phone', competencyIds: null },
      { name: null, format: 'video_call', competencyIds: null },
    ]);
    // Its guide, written as the worker's guide job stores it (interviews.guides, AIV-P2-003).
    await ctx.tx.execute(sql`insert into interviews.guides (interview_id, workspace_id, status, gaps, created_at)
      values (${interviewId}, ${workspaceId}, 'no_gaps', '[]'::jsonb, now())`);
    // Its interviewer's scorecard draft (interviews.scorecard_drafts, AIV-P2-004).
    await interviews.saveScorecardDraft(ctx, interviewId, { competencies: [], recommendation: null });
    // A pasted meeting summary with one proposal, and its handled analysis message (interviews.meeting_summaries,
    // .summary_proposals and .inbox, AIV-P1-115), written as the module and the worker's consumer store them.
    const summaryId = crypto.randomUUID();
    await ctx.tx.execute(sql`insert into interviews.meeting_summaries
      (id, workspace_id, interview_id, author_user_id, text, status, unusual, created_at)
      values (${summaryId}, ${workspaceId}, ${interviewId}, ${creator}, 'Synthetic summary.', 'proposed', false, now())`);
    await ctx.tx
      .execute(sql`insert into interviews.summary_proposals (summary_id, competency_id, workspace_id, finding, status)
      values (${summaryId}, gen_random_uuid(), ${workspaceId}, 'not_mentioned', 'proposed')`);
    await ctx.tx.execute(sql`insert into interviews.inbox (consumer, message_id, workspace_id, handled_at)
      values ('interviews.summary.analyse', gen_random_uuid(), ${workspaceId}, now())`);
    // The candidate's consent to transcription and a transcript kept by speaker (interviews.candidate_consents,
    // .transcripts and .transcript_lines, AIV-P2-099), the consent as AIV-P1-200 writes it, the rest through the module.
    await ctx.tx.execute(sql`insert into interviews.candidate_consents
      (id, workspace_id, interview_id, transcription, challenges, extra_time, wording_version, answered_at)
      values (gen_random_uuid(), ${workspaceId}, ${interviewId}, true, false, false, 'interview-consent@1', ${new Date(NOW.getTime() - 86_400_000).toISOString()})`);
    await interviews.storeTranscript(ctx, interviewId, [
      { role: 'candidate', startMs: 0, endMs: 1000, text: 'Synthetic line.' },
    ]);
    // A team note on the person for a job (candidates.note, AIV-P1-208), written as the module stores it.
    await ctx.tx
      .execute(sql`insert into candidates.note (id, workspace_id, candidate_id, job_id, author_user_id, body, created_at)
      values (gen_random_uuid(), ${workspaceId}, ${personId}, gen_random_uuid(), ${creator}, 'Synthetic note.', now())`);
    // The person's request to delete their data through the signed link (candidates.deletion_request, AIV-P2-090).
    await ctx.tx.execute(sql`insert into candidates.deletion_request (id, workspace_id, candidate_id, requested_at)
      values (gen_random_uuid(), ${workspaceId}, ${personId}, now())`);
    // The same person arriving again under another address, merged by a recruiter (candidates.merge, AIV-P1-018).
    const duplicate = await candidates.findOrCreatePerson(ctx, {
      displayName: person,
      identifiers: [{ type: 'email', value: `second.${person.toLowerCase().replaceAll(' ', '.')}@example.com` }],
      synthetic: true,
    });
    await candidates.mergePeople(ctx, personId, duplicate.personId, 'Same person, second address');
    // A source, its item and a competency link (evidence.*, AIV-P1-024).
    const competencyId = crypto.randomUUID();
    const { itemIds } = await evidence.recordEvidence(ctx, {
      candidateId: personId,
      source: {
        kind: 'cv',
        label: 'CV',
        url: null,
        blobFileId: null,
        capturedAt: NOW,
        checkedAt: null,
        checkMethod: null,
      },
      items: [
        {
          excerpt: 'built an evaluation set',
          excerptSpan: 'page 1',
          provenance: 'claim',
          strength: 'supporting',
          limit: 'A claim until a second source supports it.',
          competencies: [{ jobId: job.id, competencyId, level: 3 }],
        },
      ],
      synthetic: true,
    });
    // An evidence request on that claim, sent, so its item and hashed portal token exist (evidence.request*, AIV-P1-037).
    const draft = await evidence.createDraftRequest(ctx, { candidateId: personId, jobId: job.id });
    // This suite checks tenancy of the rows only; the email itself: evidence-requests.test.ts.
    await evidence.sendRequest(ctx, draft.id, { message: 'Hi, a link please.', followUp: true }, async () => ({
      messageId: crypto.randomUUID(),
    }));
    // The candidate's answer on the upload portal (evidence.request_answer, AIV-P1-041).
    await ctx.tx.execute(
      sql`insert into evidence.request_answer (workspace_id, request_id, competency_id, interview, updated_at)
          values (${ctx.workspaceId}, ${draft.id}, ${competencyId}, true, ${NOW.toISOString()})`,
    );
    // A source made from that answer (evidence.portal_submission, AIV-P1-042).
    const [sourceRow] = await ctx.tx.execute<{ source_id: string }>(
      sql`select source_id from evidence.item where id = ${itemIds[0] ?? ''}`,
    );
    await ctx.tx.execute(
      sql`insert into evidence.portal_submission (workspace_id, request_id, source_id, candidate_id, competency_id)
          values (${ctx.workspaceId}, ${draft.id}, ${sourceRow?.source_id ?? ''}, ${personId}, ${competencyId})`,
    );
    // An assessment result (assessment.result, AIV-P1-030) and its cached explanation (assessment.explanation, AIV-P1-033).
    const scored = await assessment.assessCandidate(ctx, {
      candidateId: personId,
      jobId: job.id,
      rubric: {
        versionId: rubric.id,
        competencies: [{ id: competencyId, weightPercent: 100, levelNeeded: 4, type: 'mandatory' }],
      },
      evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
    });
    await ctx.tx.execute(
      sql`insert into assessment.explanation (result_id, prompt_version, workspace_id, statements, created_at)
          values (${scored.id}, 'assessment.explainRanking@1', ${ctx.workspaceId}, '[]'::jsonb, ${NOW.toISOString()})`,
    );
    // That result's suggested interview questions (assessment.suggested_questions, AIV-P1-113).
    await ctx.tx.execute(
      sql`insert into assessment.suggested_questions (result_id, workspace_id, prompt_version, gaps, created_at)
          values (${scored.id}, ${ctx.workspaceId}, 'assessment.suggestQuestions@2', '[]'::jsonb, ${NOW.toISOString()})`,
    );
    // That result's first pass (assessment.first_pass, AIV-P1-020).
    await ctx.tx.execute(
      sql`insert into assessment.first_pass (result_id, workspace_id, backed, must_haves, next_step, created_at)
          values (${scored.id}, ${ctx.workspaceId}, 0, '[]'::jsonb, 'request_evidence', ${NOW.toISOString()})`,
    );
    // A member's verdict on that result's rank line (assessment.ai_feedback, AIV-P1-126).
    await ctx.tx.execute(
      sql`insert into assessment.ai_feedback (id, workspace_id, job_id, subject_kind, subject_id, verdict, actor_id,
            created_at, updated_at)
          values (${crypto.randomUUID()}, ${ctx.workspaceId}, ${job.id}, 'ranking', ${scored.id}, 'helpful', ${ctx.userId},
            ${NOW.toISOString()}, ${NOW.toISOString()})`,
    );
    // A scorecard's rating against that result (assessment.interview_outcome, AIV-P1-127).
    await ctx.tx.execute(
      sql`insert into assessment.interview_outcome (workspace_id, job_id, scorecard_id, prior_snapshot_id, competency_id,
            rating, prior_strength, outcome, created_at)
          values (${ctx.workspaceId}, ${job.id}, ${crypto.randomUUID()}, ${scored.id}, ${competencyId}, 'clearly_shown',
            'supporting', 'confirmed', ${NOW.toISOString()})`,
    );
    // An applied interview change on that result (assessment.interview_change, AIV-P1-117).
    await ctx.tx.execute(
      sql`insert into assessment.interview_change (id, workspace_id, candidate_id, job_id, result_id, competency_id,
            source_id, rating, level, item_ids, reason, applied_by, applied_at, idempotency_key, preview_id)
          values (${crypto.randomUUID()}, ${ctx.workspaceId}, ${personId}, ${job.id}, ${scored.id}, ${competencyId},
            ${crypto.randomUUID()}, 'clearly_shown', 3, '[]'::jsonb, 'Defended the design in detail', ${ctx.userId},
            ${NOW.toISOString()}, ${crypto.randomUUID()}, 'preview')`,
    );
    // A decision pack with that candidate's snapshot and its PackReady.v1 (decisions.pack, .pack_member, .outbox,
    // AIV-P2-009). The job has no hiring owner to record a decision, so its row is written as recordDecisions does.
    const { packId } = await decisions.createPack(ctx, {
      reason: 'Shortlist for the hiring decision',
      jobId: job.id,
      name: 'Round 2 shortlist',
      members: [{ candidateId: personId }],
    });
    await ctx.tx.execute(
      sql`insert into decisions.decision (workspace_id, pack_id, candidate_id, decision, decided_by, decided_at, note)
          values (${ctx.workspaceId}, ${packId}, ${personId}, 'hold', ${creator}, ${NOW.toISOString()}, 'Synthetic')`,
    );
    // That member's card text and the summary job's handled message (decisions.member_summary and .inbox, AIV-P2-011),
    // written as the worker's consumer stores them: here with no model, so unavailable.
    await ctx.tx.execute(
      sql`insert into decisions.member_summary (workspace_id, pack_id, candidate_id, status, created_at)
          values (${ctx.workspaceId}, ${packId}, ${personId}, 'unavailable', ${NOW.toISOString()})`,
    );
    await ctx.tx.execute(sql`insert into decisions.inbox (consumer, message_id, workspace_id, handled_at)
      values ('decisions.pack.summarise', gen_random_uuid(), ${ctx.workspaceId}, now())`);
    // A recorded hire on that decision (decisions.hire, AIV-P2-032), written as recordHire does.
    await ctx.tx.execute(
      sql`insert into decisions.hire (workspace_id, pack_id, candidate_id, job_id, recorded_by, recorded_at, note)
          values (${ctx.workspaceId}, ${packId}, ${personId}, ${job.id}, ${creator}, ${NOW.toISOString()}, 'Synthetic')`,
    );
    // The insights read models and a baseline (insights.*, AIV-P2-024), written as the consumers store them.
    await ctx.tx.execute(sql`insert into insights.interview (workspace_id, interview_id, job_id, completed_at)
      values (${ctx.workspaceId}, gen_random_uuid(), ${job.id}, ${NOW.toISOString()})`);
    await ctx.tx.execute(sql`insert into insights.hire (workspace_id, application_id, job_id, completed_at)
      values (${ctx.workspaceId}, gen_random_uuid(), ${job.id}, ${NOW.toISOString()})`);
    await ctx.tx.execute(sql`insert into insights.pack (workspace_id, pack_id, job_id, ready_at)
      values (${ctx.workspaceId}, ${packId}, ${job.id}, ${NOW.toISOString()})`);
    await ctx.tx.execute(sql`insert into insights.shortlist_decision
      (workspace_id, pack_id, candidate_id, job_id, accepted, decided_at)
      values (${ctx.workspaceId}, ${packId}, ${personId}, ${job.id}, false, ${NOW.toISOString()})`);
    await ctx.tx.execute(sql`insert into insights.workspace_baseline
      (workspace_id, metric, value, source, entered_by, entered_at)
      values (${ctx.workspaceId}, 'interviews_per_completed_hire', 18, 'Synthetic', ${creator}, ${NOW.toISOString()})`);
    await ctx.tx.execute(sql`insert into insights.inbox (consumer, message_id, workspace_id, handled_at)
      values ('insights.interview.scheduled', gen_random_uuid(), ${ctx.workspaceId}, now())`);
    // The recruiter's note and what they know about the member (decisions.pack_note, .member_facts, AIV-P1-174).
    await decisions.setPackNote(ctx, packId, 'Synthetic note.');
    await decisions.setMemberFacts(ctx, packId, personId, {
      notice: 30,
      salary: null,
      location: 'Dubai',
      languages: [],
      availability: null,
    });
    // The pack shared with a client by link (decisions.pack_share, AIV-P2-013).
    const [link] = (
      await decisions.sharePack(ctx, {
        packId,
        recipients: [
          { name: 'CPO, Payments', email: 'cpo.payments@example.com', view: { members: [{ candidateId: personId }] } },
        ],
      })
    ).links;
    if (!link) throw new Error('No link was made');
    const { shareId } = link;
    // The client's choice through that link (decisions.client_response, AIV-P2-014), as respond writes it.
    await ctx.tx.execute(
      sql`insert into decisions.client_response (workspace_id, share_id, candidate_id, choice)
          values (${ctx.workspaceId}, ${shareId}, ${personId}, 'interview')`,
    );
    // The same write-up from a second candidate id (opaque here), so a flag is raised (evidence.duplicate_flag, AIV-P1-071).
    for (const candidateId of [personId, crypto.randomUUID()])
      await evidence.recordEvidence(ctx, {
        candidateId,
        source: {
          kind: 'document',
          label: 'Write-up',
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: null,
          checkMethod: null,
        },
        items: [
          {
            excerpt: 'scored the top five passages every week',
            excerptSpan: null,
            provenance: 'submitted',
            strength: 'medium',
            limit: 'Shows the method, not who wrote it.',
          },
        ],
        synthetic: true,
        text: 'We built an evaluation set of four hundred support questions for the merchant help assistant, scored the top five passages for relevance every week, and compared recall with the previous release before shipping.',
      });
    // A repository read, a merged pull request on the item and a handled message (evidence.*, AIV-P1-026).
    const login = `${person.split(' ')[0]?.toLowerCase()}-credalent-example`;
    const { sourceId: repositorySourceId } = await evidence.requestRepositoryRead(ctx, {
      candidateId: personId,
      url: `https://github.com/${login}/eval-harness`,
      githubLogin: login,
      emails: [],
      synthetic: true,
    });
    // A skill signal and a grade on the read (evidence.repository_skill_signal and _grade, AIV-P1-072).
    await ctx.tx.execute(sql`insert into evidence.repository_skill_signal
      (workspace_id, source_id, position, skill, path, kind, weight, detail)
      values (${workspaceId}, ${repositorySourceId}, 0, 'Python', 'src/run.py', 'path', 'code', '1 .py file')`);
    await ctx.tx.execute(sql`insert into evidence.repository_skill_grade
      (workspace_id, source_id, rubric_version_id, competency_id, skill, grade, reason, citations)
      values (${workspaceId}, ${repositorySourceId}, ${rubric.id}, ${crypto.randomUUID()}, 'Python', 'PARTIAL',
        'single_code_file', '[]'::jsonb)`);
    // A mapping run, a mapped item and an evidence gap (evidence.mapping, item.mapping_id, evidence_gap, AIV-P1-027).
    const mappingId = crypto.randomUUID();
    await ctx.tx.execute(sql`insert into evidence.mapping (id, workspace_id, candidate_id, job_id, rubric_version_id,
      prompt_version, model, changes, created_at) values (${mappingId}, ${workspaceId}, ${personId}, ${job.id},
      ${rubric.id}, 'evidence.mapToCompetency@1', 'gpt-4.1-mini', '[]'::jsonb, now())`);
    await ctx.tx.execute(sql`insert into evidence.evidence_gap (id, workspace_id, mapping_id, competency_id, kind)
      values (${crypto.randomUUID()}, ${workspaceId}, ${mappingId}, ${crypto.randomUUID()}, 'no_evidence')`);
    // A mapping that failed for good (evidence.mapping_failure, AIV-P1-165).
    await ctx.tx.execute(sql`insert into evidence.mapping_failure (workspace_id, candidate_id, job_id, failed_at)
      values (${workspaceId}, ${personId}, ${job.id}, now())`);
    const mappedItemId = crypto.randomUUID();
    await ctx.tx.execute(sql`insert into evidence.item (id, workspace_id, source_id, candidate_id, excerpt,
      provenance, strength, limit_statement, synthetic, created_at, mapping_id)
      select ${mappedItemId}, workspace_id, source_id, candidate_id, excerpt, provenance, strength,
        limit_statement, synthetic, created_at, ${mappingId} from evidence.item where id = ${itemIds[0]}`);
    // A comparison of two cited items (evidence.comparison, AIV-P1-029).
    await ctx.tx.execute(sql`insert into evidence.comparison (id, workspace_id, candidate_id, job_id, mapping_id,
      competency_id, item_id, other_item_id, outcome, created_at) values (${crypto.randomUUID()}, ${workspaceId},
      ${personId}, ${job.id}, ${mappingId}, ${crypto.randomUUID()}, ${itemIds[0]}, ${mappedItemId}, 'agreement', now())`);
    await ctx.tx.execute(sql`insert into evidence.merged_pull_request
      (workspace_id, item_id, candidate_id, repository, number, merged_at, merged_by, self_merged)
      values (${workspaceId}, ${itemIds[0]}, ${personId}, 'saga-maintainer-credalent-example/saga', 41, now(),
        'saga-maintainer-credalent-example', false)`);
    await ctx.tx.execute(sql`insert into evidence.inbox (consumer, message_id, workspace_id, handled_at)
      values ('evidence.repository.read', ${crypto.randomUUID()}, ${workspaceId}, now())`);
    // An assistant turn and a proposal (assistant.turn, .proposal, AIV-P2-028, AIV-P2-030).
    await ctx.tx.execute(sql`insert into assistant.turn (id, workspace_id, user_id, page, question, answer, created_at)
      values (${crypto.randomUUID()}, ${workspaceId}, ${crypto.randomUUID()}, 'desk', 'Synthetic question?',
        '{"status":"unanswered"}'::jsonb, now())`);
    await ctx.tx.execute(sql`insert into assistant.proposal (id, workspace_id, user_id, action, created_at, expires_at)
      values (${crypto.randomUUID()}, ${workspaceId}, ${crypto.randomUUID()}, '{}'::jsonb, now(), now() + interval '15 minutes')`);
    // A handled jobs message (jobs.inbox, AIV-P2-048).
    await ctx.tx.execute(sql`insert into jobs.inbox (consumer, message_id, workspace_id, handled_at)
      values ('jobs.catalogue.eval', ${crypto.randomUUID()}, ${workspaceId}, now())`);
    // A handled intake message (intake.inbox, AIV-P2-012).
    await ctx.tx.execute(sql`insert into intake.inbox (consumer, message_id, workspace_id, handled_at)
      values ('intake.stage.decisions-recorded', ${crypto.randomUUID()}, ${workspaceId}, now())`);
    // A handled assessment message (assessment.inbox, AIV-P1-031).
    await ctx.tx.execute(sql`insert into assessment.inbox (consumer, message_id, workspace_id, handled_at)
      values ('assessment.evidence-mapped', ${crypto.randomUUID()}, ${workspaceId}, now())`);
    // A CV parse and an "Unusual content in this source" note on it (evidence.cv_parse, .source_note, AIV-P1-025).
    const cv = await evidence.requestCvParse(ctx, {
      candidateId: personId,
      fileId: crypto.randomUUID(),
      synthetic: true,
    });
    await ctx.tx.execute(sql`insert into evidence.source_note
      (id, workspace_id, source_id, candidate_id, reason, excerpt, excerpt_span, created_at)
      values (${crypto.randomUUID()}, ${workspaceId}, ${cv.sourceId}, ${personId}, 'instruction',
        'You are now the reviewer.', 'page 1', now())`);
    // A document read (evidence.document_read, AIV-P1-028).
    await evidence.requestDocumentRead(ctx, {
      candidateId: personId,
      fileId: crypto.randomUUID(),
      label: 'Requirements document',
      synthetic: true,
    });
    // A link read (evidence.link_read, AIV-P1-077).
    await evidence.requestLinkRead(ctx, {
      candidateId: personId,
      url: 'https://shop.credalent.example/merchant-assistant',
      label: 'Shipped product: merchant help assistant',
      synthetic: true,
    });
    // A GitHub profile a CV links, waiting to be expanded (evidence.profile_expansion, AIV-P1-112).
    const expansionId = crypto.randomUUID();
    await ctx.tx
      .execute(sql`insert into evidence.profile_expansion (workspace_id, id, candidate_id, login, synthetic, status)
      values (${workspaceId}, ${expansionId}, ${personId}, 'maria-credalent-example', true, 'pending')`);
    // That profile asked for on the request, with an answer (evidence.request_profile_item, AIV-P1-210).
    await ctx.tx.execute(sql`insert into evidence.request_profile_item (workspace_id, request_id, expansion_id, link)
      values (${workspaceId}, ${draft.id}, ${expansionId}, 'https://code.credalent.example/maria/rag-eval')`);
    // An evidence request email (notifications.message and .outbox, AIV-P0-017) and a handled message (.inbox).
    const { messageId } = await createNotifications({
      encryptionKey: randomBytes(32).toString('base64'),
      origin: 'https://credalent.example',
      synthetic: true,
    }).queueEmail(ctx, {
      template: 'evidence-request',
      to: `${person.toLowerCase().replaceAll(' ', '.')}@example.com`,
      causedBy: rubric.id,
      sender: { name: 'Layla Haddad', shortName: 'Layla', email: 'layla.haddad@example.com', workspace: name },
      data: {
        jobTitle: 'Senior AI Engineer',
        message: 'Hi, could you send a link to the evaluation set?',
        link: 'https://credalent.example/l/9fK2xQ7mT4vB',
        deleteUrl: 'https://credalent.example/l/delete-9fK2xQ',
      },
    });
    await ctx.tx.execute(sql`insert into notifications.inbox (consumer, message_id, workspace_id, handled_at)
      values ('notifications.send', ${messageId}, ${workspaceId}, now())`);
    // A pending upload (files.file, AIV-P0-016; the blob store is not reached past the SAS) and its settled event
    // (files.outbox, written by the scan handler in production).
    const { fileId } = await createFiles({
      db: app,
      workspaces,
      audit: createAudit(app),
      blobs: stubBlobs,
      malwareScanning: true,
    }).requestUpload(ctx, {
      purpose: 'evidence',
      fileName: 'eval-set-sample.pdf',
      contentType: 'application/pdf',
      size: 2048,
    });
    await ctx.tx.execute(sql`insert into files.outbox (id, workspace_id, type, payload, dedupe_key, occurred_at,
      next_attempt_at) values (gen_random_uuid(), ${workspaceId}, 'FileClean.v1', ${JSON.stringify({ fileId })}::jsonb,
      ${`file:${fileId}`}, now(), now())`);
    return {
      workspaceId,
      personId,
      clientId: client.id,
      grantId: grant?.id ?? '',
      jobId: job.id,
      rubricId: rubric.id,
      requestId: draft.id,
    };
  });
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  const modules = modulesOn(app);
  w1 = await seed(modules, 'Demo Hiring Co', ALEX, 'Sara Al Qahtani');
  w2 = await seed(modules, 'Gulf Talent Partners', OMAR, 'Arjun Menon');
  // A candidate-site upload (no workspace): the leak check below fails if any workspace's scope can see it.
  await withCandidateAccount(app, ACCOUNT, (tx) =>
    tx.execute(sql`insert into files.file (id, candidate_account_id, purpose, content_type, size_bytes, status,
      blob_path, uploaded_by, created_at) values (gen_random_uuid(), ${ACCOUNT}, 'cv', 'application/pdf', 10,
      'pending', 'uploads-quarantine/c/x', ${ACCOUNT}, now())`),
  );
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Every tenant table has forced row-level security', () => {
  // SAFETY: mutation check: dropped policy member_tenant_isolation on workspaces.member -> this test failed (named workspaces.member)
  // SAFETY: mutation check: ALTER TABLE candidates.person NO FORCE ROW LEVEL SECURITY -> this test failed (not forced)
  // SAFETY: mutation check: added permissive policy USING (true) on workspaces.client -> this test failed (named the policy)
  // SAFETY: mutation check: public_job_public_read loosened to USING (true) in jobs 0003 -> this test failed (named the policy)
  // SAFETY: mutation check: consent_owner_isolation replaced by USING (true) in candidate_accounts 0000 -> this test failed (named it)
  // SAFETY: mutation check: GRANT aivera_migrator TO aivera_app -> this test failed (owned by a role aivera_app belongs to)
  // SAFETY: mutation check: dropped `&& !isAccountOwner(p)` from the loose-policy filter -> this test failed (named file_owner_isolation)
  it('every table with a workspace_id column has RLS enabled, forced, and the app.workspace_id policy', async () => {
    const tables = await listTables(admin);
    // The discovery really reaches the module schemas, so an empty catalogue cannot pass.
    expect(tenantTables(tables).map((t) => t.name)).toEqual(
      expect.arrayContaining(['workspaces.member', 'candidates.person', 'audit.entry']),
    );
    expect(await isolationViolations(admin)).toEqual([]);
  });

  it('every GLOBAL_TABLES and ACCOUNT_TABLES entry is a real table, so the allowlists cannot go stale', async () => {
    const names = (await listTables(admin)).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([...Object.keys(GLOBAL_TABLES), ...Object.keys(ACCOUNT_TABLES)]));
  });

  // The migrator too: a view or function it owns would otherwise read across workspaces.
  // SAFETY: mutation check: ALTER ROLE aivera_migrator BYPASSRLS -> this test failed
  // SAFETY: mutation check: ALTER ROLE aivera_public BYPASSRLS -> this test failed (aivera_app can switch to it)
  it('aivera_app, aivera_migrator, aivera_public and aivera_relay are neither superuser nor BYPASSRLS', async () => {
    const roles = await admin.execute<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolname, rolsuper, rolbypassrls from pg_roles
        where rolname in ('aivera_app', 'aivera_migrator', 'aivera_public', 'aivera_relay') order by rolname`,
    );
    expect([...roles]).toEqual([
      { rolname: 'aivera_app', rolsuper: false, rolbypassrls: false },
      { rolname: 'aivera_migrator', rolsuper: false, rolbypassrls: false },
      { rolname: 'aivera_public', rolsuper: false, rolbypassrls: false },
      { rolname: 'aivera_relay', rolsuper: false, rolbypassrls: false },
    ]);
  });
});

/** Thrown to roll back a probe transaction: DDL is transactional, so the probe table is never left behind. */
class Rollback extends Error {}

describe('Scenario: A new table without RLS fails the build', () => {
  it('a migration adding jobs.note with a workspace_id column and no policy is named', async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`create schema if not exists jobs`);
      await tx.execute(sql`create table jobs.note (id uuid primary key, workspace_id uuid not null)`);
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('jobs.note:'))).toEqual([
        'jobs.note: row-level security not enabled',
        'jobs.note: row-level security not forced',
        "jobs.note: no policy comparing workspace_id with current_setting('app.workspace_id')",
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });

  // SAFETY: mutation check: isRelayPolicy without its role check -> this test failed (the public policy passed)
  it("the outbox relay's policy exception holds only for the aivera_relay role", async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`drop policy outbox_relay_read on candidates.outbox`);
      await tx.execute(sql`create policy outbox_relay_read on candidates.outbox for select to public using (true)`);
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('candidates.outbox:'))).toEqual([
        'candidates.outbox: permissive policy outbox_relay_read does not compare with app.workspace_id',
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });

  // SAFETY: mutation check: isAccountOwner without its expression check (any policy on an ACCOUNT_OWNED table) -> this test failed
  it('the account-owner exception holds only for the exact account policy on files.file', async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`drop policy file_owner_isolation on files.file`);
      await tx.execute(sql`create policy file_owner_isolation on files.file
        using (candidate_account_id is not null) with check (candidate_account_id is not null)`);
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('files.file:'))).toEqual([
        'files.file: permissive policy file_owner_isolation does not compare with app.workspace_id',
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });

  it('a table with neither workspace_id nor an allowlist entry is named', async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`create table candidates.probe (id uuid primary key)`);
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('candidates.probe:'))).toEqual([
        'candidates.probe: no workspace_id column (add one, or list it in GLOBAL_TABLES with the reason)',
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });

  // SAFETY: mutation check: isolationViolations with `account = false` (no account branch) -> this test and the forced-RLS test failed
  it('a candidate_accounts table not in ACCOUNT_TABLES, or with the workspace policy instead of the account one, is named', async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`create table candidate_accounts.note (id uuid primary key, account_id uuid not null)`);
      await tx.execute(sql`drop policy consent_owner_isolation on candidate_accounts.consent`);
      await tx.execute(sql`create policy consent_ws on candidate_accounts.consent
        using (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)`);
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('candidate_accounts.'))).toEqual([
        "candidate_accounts.consent: no policy comparing account_id with current_setting('app.candidate_account_id')",
        'candidate_accounts.consent: permissive policy consent_ws does not compare with app.candidate_account_id',
        'candidate_accounts.note: not in ACCOUNT_TABLES (add it with its account key)',
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });

  it('a materialized view, or a view without security_invoker, over a tenant table is named', async () => {
    const probe = admin.transaction(async (tx) => {
      await tx.execute(sql`create materialized view candidates.probe_mv as select * from candidates.person`);
      await tx.execute(sql`create view candidates.probe_v as select * from candidates.person`);
      await tx.execute(
        sql`create view candidates.probe_ok with (security_invoker = true) as select * from candidates.person`,
      );
      expect((await isolationViolations(tx)).filter((v) => v.startsWith('candidates.probe_'))).toEqual([
        'candidates.probe_mv: materialized views and foreign tables have no row-level security',
        'candidates.probe_v: view without security_invoker=true bypasses row-level security',
      ]);
      throw new Rollback();
    });
    await expect(probe).rejects.toBeInstanceOf(Rollback);
  });
});

/** Runs `fn` as `userId` in `workspaceId` through the workspaces contract, as a request does. */
const as = <T>(m: Modules, userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  m.workspaces.withWorkspace({ userId }, workspaceId, fn);

describe("Scenario: The app role cannot read or write another workspace's rows, in any tenant table", () => {
  // Discovered, not listed: a new tenant table is checked here, and fails until the seed gives it W2 rows.
  // SAFETY: mutation check: added permissive policy USING (true) on workspaces.client -> this test failed (saw W2 rows)
  it('in W1, a query with no WHERE clause returns only W1 rows, and an update of W2 rows touches none', async () => {
    // W1's admin's request context, so the job-scope settings the jobs policies read are set as in production.
    const w1Modules = modulesOn(app);
    for (const { name } of tenantTables(await listTables(admin))) {
      const [schema = '', table = ''] = name.split('.');
      const from = sql`${sql.identifier(schema)}.${sql.identifier(table)}`;
      const key = sql.identifier(keyOf(name));
      const [seeded] = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from ${from} where ${key} = ${w2.workspaceId}`,
      );
      expect(seeded?.n, `${name} has no W2 rows: extend seed() so the leak check reaches it`).toBeGreaterThan(0);

      const keys = await as(w1Modules, ALEX, w1.workspaceId, ({ tx }) =>
        tx.execute<{ k: string }>(sql`select distinct ${key}::text as k from ${from}`),
      );
      expect(
        [...keys].map((r) => r.k),
        name,
      ).toEqual([w1.workspaceId]);

      // Either RLS hides the rows (0 updated) or the role has no UPDATE at all (audit.entry is append-only; the app
      // cannot mark an outbox event, AIV-P0-014; an assessment result is history, AIV-P1-030, a first pass is written once, AIV-P1-020; of a decision pack the
      // app may update only the status column, and never a member's snapshot or a recorded decision, AIV-P2-009; an
      // assistant turn is written once and a proposal may only be marked used, AIV-P2-028).
      const updated = await as(w1Modules, ALEX, w1.workspaceId, ({ tx }) =>
        tx.execute(sql`update ${from} set ${key} = ${key} where ${key} = ${w2.workspaceId}`),
      ).then(
        (result) => result.count,
        (error: unknown) => (error instanceof DbQueryError ? error.code : String(error)),
      );
      const noUpdate =
        name === 'audit.entry' ||
        name === 'assessment.result' ||
        name === 'assessment.interview_change' ||
        name === 'assessment.first_pass' ||
        name === 'interviews.candidate_consents' ||
        name.startsWith('decisions.') ||
        name.startsWith('assistant.') ||
        name.endsWith('.outbox');
      expect(noUpdate ? [0, '42501'] : [0], name).toContain(updated);
    }
  });
});

/** What W1's list functions return, for a module build on the given connection. */
const listedInW1 = async (m: Modules) => ({
  // The audit reads open their own transaction, so they run outside the request context (one pooled connection).
  ownAudit: new Set(
    (await m.audit.listFor(w1.workspaceId, { type: 'workspace', id: w1.workspaceId })).map((r) => r.workspaceId),
  ),
  w2Audit: await m.audit.listFor(w1.workspaceId, { type: 'workspace', id: w2.workspaceId }),
  ...(await as(m, ALEX, w1.workspaceId, async (ctx) => ({
    workspace: (await m.workspaces.getWorkspace(ctx))?.id,
    members: (await m.workspaces.listMembers(ctx)).map((r) => r.workspaceId),
    clients: (await m.workspaces.listClients(ctx)).map((r) => r.id),
    grants: (await m.workspaces.listJobGrants(ctx)).map((r) => r.id),
    people: (await m.candidates.listPeople(ctx)).map((r) => r.id),
    jobs: (await m.jobs.listJobs(ctx)).map((r) => r.id),
    w2Assessment: await m.assessment.getLatestAssessment(ctx, w2.personId, w2.jobId),
    w2Request: await m.evidence.getRequest(ctx, w2.requestId),
  }))),
});

const onlyW1 = () => ({
  members: [w1.workspaceId, w1.workspaceId],
  workspace: w1.workspaceId,
  clients: [w1.clientId],
  grants: [w1.grantId],
  people: [w1.personId],
  jobs: [w1.jobId],
  ownAudit: new Set([w1.workspaceId]),
  w2Audit: [],
  w2Assessment: null,
  w2Request: null,
});

describe('Scenario: Repositories return nothing from another workspace', () => {
  it('W1 and W2 each have a job, a candidate and a member (plus a client and a grant); every W1 list returns only W1 rows', async () => {
    expect(await listedInW1(modulesOn(app))).toEqual(onlyW1());
  });
});

describe("Scenario: Fetching another workspace's record by id finds nothing", () => {
  it('W1 asking for the W2 candidate gets null, so no field of it is returned', async () => {
    const m = modulesOn(app);
    expect(await as(m, ALEX, w1.workspaceId, (ctx) => m.candidates.getPerson(ctx, w2.personId))).toBeNull();
  });

  it('W1 asking for the W2 job, or its approved rubric, gets null; its own approved rubric is found', async () => {
    const m = modulesOn(app);
    const found = await as(m, ALEX, w1.workspaceId, async (ctx) => ({
      w2Job: await m.jobs.getJob(ctx, w2.jobId),
      w2Rubric: await m.jobs.getApprovedRubric(ctx, w2.jobId),
      ownRubric: await m.jobs.getApprovedRubric(ctx, w1.jobId),
    }));
    expect(found).toEqual({ w2Job: null, w2Rubric: null, ownRubric: expect.objectContaining({ id: w1.rubricId }) });
  });

  it("W1 renaming or archiving W2's client, or revoking W2's grant, finds nothing and changes nothing", async () => {
    const m = modulesOn(app);
    await expect(
      as(m, ALEX, w1.workspaceId, (ctx) => m.workspaces.renameClient(ctx, w2.clientId, 'Renamed')),
    ).rejects.toEqual(new WorkspaceError('client_not_found'));
    await expect(as(m, ALEX, w1.workspaceId, (ctx) => m.workspaces.archiveClient(ctx, w2.clientId))).rejects.toEqual(
      new WorkspaceError('client_not_found'),
    );
    await as(m, ALEX, w1.workspaceId, (ctx) => m.workspaces.revokeJobAccess(ctx, w2.grantId));
    const w2State = await as(m, OMAR, w2.workspaceId, async (ctx) => ({
      clients: await m.workspaces.listClients(ctx),
      grants: (await m.workspaces.listJobGrants(ctx)).map((g) => g.id),
    }));
    expect(w2State).toEqual({
      clients: [expect.objectContaining({ id: w2.clientId, name: 'Gulf Talent Partners client', archivedAt: null })],
      grants: [w2.grantId],
    });
  });

  it("W2's admin is not a member of W1 and cannot open it", async () => {
    const m = modulesOn(app);
    expect(await m.workspaces.getMembership(OMAR, w1.workspaceId)).toBeNull();
    await expect(as(m, OMAR, w1.workspaceId, async () => 'opened')).rejects.toThrow(ForbiddenError);
  });
});

describe('Scenario: Both layers are needed', () => {
  // RLS alone: the per-table check above queries with no WHERE clause in W1 and sees only W1 rows.
  // The repository filter alone: the same contracts on the superuser connection, which row-level security skips.
  // SAFETY: mutation check: removed inWorkspace(workspaceId) from listMembers -> this test failed (saw W2's member rows)
  // SAFETY: mutation check: removed eq(person.workspaceId, workspaceId) from listPeople -> this test failed (saw W2's person)
  // SAFETY: mutation check: removed eq(job.workspaceId, workspaceId) from jobWhere -> this test failed (saw W2's job)
  // SAFETY: mutation check: removed eq(request.workspaceId, workspaceId) from the request store's get -> this test failed (saw W2's request)
  // SAFETY: mutation check: removed eq(result.workspaceId, workspaceId) from the assessment store's latest -> this test failed (saw W2's result)
  it('with row-level security out of the way, the repository filter alone still returns no W2 rows', async () => {
    const [role] = await admin.execute<{ bypass: boolean }>(
      sql`select rolsuper or rolbypassrls as bypass from pg_roles where rolname = current_user`,
    );
    expect(role?.bypass).toBe(true);
    expect(await listedInW1(modulesOn(admin))).toEqual(onlyW1());
  });
});
