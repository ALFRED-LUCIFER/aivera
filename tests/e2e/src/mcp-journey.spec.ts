import { createHash } from 'node:crypto';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-249: the connector's recruiter journey as ChatGPT and Claude drive it, with the MCP SDK's own client and OAuth
// helpers against /api/mcp: the host-requirements check, OAuth, then every tool from a job draft to a sent interview
// invitation, each write previewed and confirmed. The stand-in client (OAUTH_TEST_CLIENT, server/oauth.ts) is a CIMD
// client whose callback is intercepted, never reached; oauth.spec.ts covers consent, decline and the refused requests.
// The workspace is approved with one admin, so the first run (AIV-P1-245) goes straight to "run"; its other answers are
// apps/web/src/server/mcp.test.ts. The rubric is approved through the jobs contract (no tool approves one), and the
// assessments are written as the worker leaves them (pilot-journey.spec.ts): this harness runs no worker.
// shortcut: the 5 CVs arrive through intake's contract, not the upload page, because the harness has no Blob storage
// (upload-link.spec.ts); and with no CV file there is no CV text to plant a sentence in, so the contact checker covers
// emails, phones and meeting links only. Drive the upload page and plant the sentence when e2e gets Azurite.

const CLIENT_ID = 'https://client.credalent.example/oauth/metadata.json';
const CALLBACK = 'https://client.credalent.example/callback';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const clientInformation = { client_id: CLIENT_ID };

/** Claude's limit: a host gives up on an answer after 10 s. */
async function within10s<T>(act: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await act();
  expect(performance.now() - started).toBeLessThan(10_000);
  return result;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TIME = /\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g;

/**
 * Fails when a tool result, its structured content or its text, holds an email address, a phone number or a meeting
 * link (AGENTS.md 1.2, ADR-021). Ids and ISO times are removed first: their digit runs are not phone numbers.
 */
// The planted CV sentence joins these checks when the upload page can store a CV here (see the shortcut at the top).
// SAFETY: mutation check: get_candidate_evidence showed the candidate's stored email after the name -> the journey
// failed here
function expectNoContactData(result: unknown) {
  const text = JSON.stringify(result).replace(UUID, '').replace(ISO_TIME, '');
  expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  expect(text).not.toMatch(/\+?\d(?:[\s().-]?\d){7,}/);
  expect(text).not.toMatch(/teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|zoom\.us/i);
}

/** Every tool call of the journey: within the hosts' limit, and nothing a host may not see. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await within10s(() => client.callTool({ name, arguments: args }));
  expectNoContactData(result);
  return result;
}

/** Discovery as the SDK does it, from the MCP URL: its schemas parse both documents, as a host's would. */
async function discover(mcpUrl: URL) {
  const { authorizationServerUrl, authorizationServerMetadata, resourceMetadata } =
    await discoverOAuthServerInfo(mcpUrl);
  if (!authorizationServerMetadata || !resourceMetadata) throw new Error('No OAuth metadata found');
  return { authorizationServerUrl, metadata: authorizationServerMetadata, resourceMetadata };
}

/** The workspace admin turns ChatGPT and Claude on, through the composition root as seed.ts writes the cast. */
async function turnConnectorOn(workspaceId: string, adminId: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    await workspaces.withWorkspace({ userId: adminId }, workspaceId, (ctx) =>
      workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked for it' }),
    );
  } finally {
    await db.$client.end();
  }
}

/** The resource an access token was issued for: tokens are opaque, so its audience is the grant's stored resource. */
async function audienceOf(accessToken: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const hash = createHash('sha256').update(accessToken).digest('base64url');
    const [grant] = await db.execute<{ resource: string }>(
      sql`select resource from identity.oauth_grant where access_token_hash = ${hash}`,
    );
    return grant?.resource;
  } finally {
    await db.$client.end();
  }
}

/** The job's modules over one connection, in the workspace as its admin, as seed.ts writes the cast. */
async function asAdmin<T>(
  workspaceId: string,
  adminId: string,
  act: (m: ReturnType<typeof modules>, ctx: WorkspaceContext) => Promise<T>,
): Promise<T> {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const m = modules(db);
    return await m.workspaces.withWorkspace({ userId: adminId }, workspaceId, (ctx) => act(m, ctx));
  } finally {
    await db.$client.end();
  }
}
function modules(db: ReturnType<typeof createDb>) {
  const audit = createAudit(db);
  const workspaces = createWorkspaces(db, audit);
  const jobs = createJobs(workspaces, audit);
  const applied = createCandidateJobResolver(jobs);
  return {
    workspaces,
    jobs,
    intake: createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit),
    evidence: createEvidence(workspaces, audit, undefined, applied),
    assessment: createAssessment(workspaces, audit, jobs, undefined, applied),
  };
}

/** The admin approves the scoring guide the model drafted after create_job_draft: no tool approves one. */
async function approveDraftedRubric(workspaceId: string, adminId: string, jobId: string) {
  // The draft is written after the tool answers (draftRubric), so wait for it.
  await expect
    .poll(
      () => asAdmin(workspaceId, adminId, async ({ jobs }, ctx) => (await jobs.listRubricVersions(ctx, jobId))?.length),
      { timeout: 30_000 },
    )
    .toBe(1);
  await asAdmin(workspaceId, adminId, async ({ jobs }, ctx) => {
    const [draft] = (await jobs.listRubricVersions(ctx, jobId)) ?? [];
    if (!draft) throw new Error('No drafted scoring guide.');
    await jobs.approveRubric(ctx, draft.id);
  });
}

const CANDIDATES = ['Daniel Novak', 'Priya Nair', 'Maria Santos', 'Omar Al Suwaidi', 'Rana Malik'] as const;
// The fake model's evidence-request fixtures (ai-fixtures.json) answer these two claims, as seed.ts records them.
const CLAIMS = [
  'States they built a Gulf Arabic evaluation set. Nothing to inspect yet.',
  'Shipped a merchant help assistant.',
];

/**
 * Five synthetic CVs on the job, each with an email and a phone the tools must never return, read and assessed as the
 * worker leaves them: a checked repository for the first competency, ranked by level, and claims that widen "up to".
 * The first (top-ranked) candidate's claims are the two the evidence request asks about.
 */
async function addAssessedCandidates(workspaceId: string, adminId: string, jobId: string) {
  const stamp = Date.now().toString(36);
  await asAdmin(workspaceId, adminId, async ({ intake, evidence, assessment }, ctx) => {
    const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, jobId);
    if (!rubric) throw new Error('The rubric was not approved.');
    const [shown, first, second] = rubric.competencies;
    if (!shown || !first || !second) throw new Error('The drafted rubric has fewer than three competencies.');
    for (const [i, displayName] of CANDIDATES.entries()) {
      const { personId } = await receiveConfirmed(intake, ctx, {
        jobId,
        person: {
          displayName,
          identifiers: [
            { type: 'email', value: `candidate-${i}+${stamp}@example.com` },
            { type: 'phone', value: `+971 50 555 010${i}` },
            { type: 'cv_hash', value: createHash('sha256').update(`${stamp}${i}`).digest('hex') },
          ],
          synthetic: true,
        },
        source: 'linkedin',
        fileIds: [crypto.randomUUID()],
      });
      const claims = i === 0 ? CLAIMS : ['raised answer accuracy from 71% to 88%'];
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'repository',
          label: 'rag-service',
          url: 'https://code.credalent.example/candidate/rag-service',
          blobFileId: null,
          capturedAt: new Date('2026-11-10T08:00:00.000Z'),
          checkedAt: new Date('2026-11-12T08:00:00.000Z'),
          checkMethod: 'Commit history',
        },
        items: [
          {
            excerpt: `authored ${300 - i * 40} of 340 commits`,
            excerptSpan: null,
            provenance: 'corroborated',
            strength: 'strong',
            limit: 'Shows the code, not its use.',
            competencies: [{ jobId, competencyId: shown.id, level: 5 - i }],
          },
        ],
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'cv',
          label: 'CV',
          url: null,
          blobFileId: null,
          capturedAt: new Date('2026-11-10T08:00:00.000Z'),
          checkedAt: null,
          checkMethod: null,
        },
        items: claims.map((excerpt, n) => ({
          excerpt,
          excerptSpan: null,
          provenance: 'claim' as const,
          strength: 'supporting' as const,
          limit: 'A claim until a second source supports it.',
          competencies: [{ jobId, competencyId: (n === 0 ? first : second).id, level: 4 }],
        })),
        synthetic: true,
      });
      await assessment.assessCandidate(ctx, {
        candidateId: personId,
        jobId,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, personId, jobId),
      });
    }
  });
}

/** What the write tools change, read in the workspace: a write without a valid confirmation leaves all of it as it was. */
async function written(workspaceId: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => {
      // jobs.job is job-scoped too (app.job_scope, from a member's grants): this read sees every job, as an admin does.
      await tx.execute(sql`select set_config('app.job_scope', 'all', true)`);
      return {
        jobs: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from jobs.job`))[0]?.n,
        stages: (
          await tx.execute<{ stage: string; n: number }>(
            sql`select stage, count(*)::int as n from intake.application group by stage order by stage`,
          )
        ).map((r) => `${r.stage} ${r.n}`),
        interviews: (
          await tx.execute<{ status: string; at: string | null }>(
            sql`select status, scheduled_at::text as at from interviews.interview order by created_at`,
          )
        ).map((r) => `${r.status} ${r.at}`),
        requests: (
          await tx.execute<{ status: string }>(sql`select status from evidence.request order by created_at`)
        ).map((r) => r.status),
        messages: (
          await tx.execute<{ template: string }>(sql`select template from notifications.message order by created_at`)
        ).map((r) => r.template),
        audit: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from audit.entry`))[0]?.n,
      };
    });
  } finally {
    await db.$client.end();
  }
}

const UNCONFIRMED = 'This preview has expired or changed. Ask me to prepare it again.';
type Result = Awaited<ReturnType<Client['callTool']>>;
const textOf = (result: Result) =>
  (result.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');
/** A tool's structured content, as the tool's output schema (apps/web/src/features/mcp/domain) gives it. */
const content = <T>(result: Result): T => {
  expect(result.isError, textOf(result)).toBeFalsy();
  return result.structuredContent as T;
};
type Preview = { confirmationId: string; summary: string };

/** A write tool's preview, then its confirm, with "nothing changes" checked between them on the tables it writes. */
async function previewThenConfirm(
  client: Client,
  workspaceId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ preview: Preview; applied: Result }> {
  const before = await written(workspaceId);
  const preview = content<Preview>(await call(client, name, args));
  // Scenario Outline: A write without a valid confirmation changes nothing: a call with no confirmationId is the preview.
  // SAFETY: mutation check: mcpWriteTool applied choose_for_interview without a confirmation -> this assertion failed
  // (the stages and interviews moved)
  expect(await written(workspaceId)).toEqual(before);
  expect(preview.confirmationId).toMatch(UUID);
  return { preview, applied: await call(client, name, { ...args, confirmationId: preview.confirmationId }) };
}

/** A confirm that must be refused: the tool says why (the preview expired, by default), and nothing it writes changed. */
async function expectUnconfirmed(
  client: Client,
  workspaceId: string,
  name: string,
  args: Record<string, unknown>,
  refusal = UNCONFIRMED,
) {
  const before = await written(workspaceId);
  const refused = await call(client, name, args);
  expect(refused.isError).toBe(true);
  expect(textOf(refused)).toBe(refusal);
  expect(await written(workspaceId)).toEqual(before);
}

/**
 * Scenario: The journey runs from a job draft to a sent invitation, with the outline "A write without a valid
 * confirmation changes nothing" at each write. Every call goes through `call`: within 10 s, no contact data.
 */
async function journey(client: Client, page: Page, workspaceId: string, adminId: string) {
  const { jobTypes } = content<{ jobTypes: { id: string }[] }>(await call(client, 'list_job_types'));
  expect(jobTypes.map((type) => type.id)).toContain('ai_llm_engineering');
  const draft = {
    title: 'Platform Engineer',
    jobTypeId: 'ai_llm_engineering',
    description:
      // The words the fake model's rubric draft cites (ai-fixtures.json), as pilot-journey.spec.ts writes them.
      'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
      'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
      'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
      'The assistant answers merchants in Arabic and English.',
  };
  const created = await previewThenConfirm(client, workspaceId, 'create_job_draft', draft);
  expect(created.preview.summary).toContain('Nothing changes until you confirm.');
  const { job } = content<{ job: { id: string; title: string } }>(created.applied);
  expect(job.title).toBe('Platform Engineer');
  const jobId = job.id;

  // After the draft the tool writes once it has answered, so the snapshot sees nothing else move.
  await approveDraftedRubric(workspaceId, adminId, jobId);
  // A used confirmationId, with the same input, is refused: no second job.
  await expectUnconfirmed(client, workspaceId, 'create_job_draft', {
    ...draft,
    confirmationId: created.preview.confirmationId,
  });
  expect(content<{ jobs: unknown[] }>(await call(client, 'list_jobs')).jobs).toHaveLength(1);

  // The upload link opens Credalent's own upload page for this recruiter; the CVs arrive through intake (see the top).
  const { link } = content<{ link: string }>(await call(client, 'get_cv_upload_link', { jobId }));
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: 'Add CVs to Platform Engineer' })).toBeVisible();
  await addAssessedCandidates(workspaceId, adminId, jobId);

  await expect
    .poll(
      async () =>
        content<{ assessed: { value: number } }>(await call(client, 'get_job_progress', { jobId })).assessed.value,
    )
    .toBe(5);

  // Every candidate's stage before anyone is chosen: one stage, five people.
  const settled = (await written(workspaceId)).stages;
  expect(settled).toEqual([expect.stringMatching(/ 5$/)]);
  const stage = settled[0]?.replace(/ 5$/, '') ?? '';

  type Ranked = { candidateId: string; name: string; score: { text: string }; reason: { citation: unknown } | null };
  const ranking = content<{ total: number; candidates: Ranked[] }>(await call(client, 'get_ranking', { jobId }));
  expect(ranking.total).toBe(5);
  expect(ranking.candidates.map((c) => c.name)).toEqual([...CANDIDATES]);
  for (const candidate of ranking.candidates) {
    expect(candidate.score.text).toMatch(/^\d+ of 100 backed by evidence · up to \d+ if claims hold$/);
    expect(candidate.reason?.citation).toBeTruthy();
  }
  const first = ranking.candidates[0]?.candidateId ?? '';

  // AIV-P1-238: get_ranking links its widget, and the server serves it as an MCP Apps resource; the widget itself is
  // mcp-ranking-widget.spec.ts.
  const RANKING = 'ui://credalent/ranking';
  const { tools } = await within10s(() => client.listTools());
  expect(tools.find((tool) => tool.name === 'get_ranking')).toMatchObject({
    _meta: { ui: { resourceUri: RANKING } },
  });
  const { contents } = await within10s(() => client.readResource({ uri: RANKING }));
  expect(contents).toEqual([
    expect.objectContaining({
      uri: RANKING,
      mimeType: 'text/html;profile=mcp-app',
      text: expect.stringMatching(/^<!DOCTYPE html>/),
    }),
  ]);

  type Profile = { name: string; competencies: { evidence: { citation: unknown }[] }[]; gaps: unknown[] };
  const profile = content<Profile>(await call(client, 'get_candidate_evidence', { candidateId: first, jobId }));
  expect(profile.name).toBe(CANDIDATES[0]);
  expect(profile.competencies.flatMap((c) => c.evidence).every((e) => e.citation)).toBe(true);
  expect(profile.gaps.length).toBeGreaterThan(0);

  // request_evidence: another tool's confirmationId is refused, then its own sends.
  const ask = { candidateId: first, jobId };
  const asked = content<Preview>(await call(client, 'request_evidence', ask));
  expect(asked.summary).toContain('Nothing is sent until you confirm.');
  await expectUnconfirmed(client, workspaceId, 'request_evidence', {
    ...ask,
    confirmationId: created.preview.confirmationId,
  });
  content(await call(client, 'request_evidence', { ...ask, confirmationId: asked.confirmationId }));

  const chosen = await previewThenConfirm(client, workspaceId, 'choose_for_interview', {
    jobId,
    candidateId: first,
    reason: 'Strongest backed evidence for LLM systems in production.',
  });
  expect(textOf(chosen.applied)).toContain('Nobody else changed, and nobody was contacted.');

  type ToSchedule = { interviews: { id: string; round: string }[]; interviewers: { id: string }[] };
  const toSchedule = content<ToSchedule>(await call(client, 'list_interviews_to_schedule', { jobId }));
  const interviewId = toSchedule.interviews[0]?.id ?? '';
  expect(toSchedule.interviews.map((i) => i.round)).toEqual(['Round 1']);
  const slot = {
    interviewId,
    // A week ahead, on the hour: never in the past, whenever the test runs.
    startsAt: new Date(Math.ceil((Date.now() + 7 * 24 * 3_600_000) / 3_600_000) * 3_600_000).toISOString(),
    interviewerId: toSchedule.interviewers[0]?.id ?? '',
    meetingUrl: 'https://teams.microsoft.com/l/meetup-join/credalent-e2e-round-1',
  };
  const scheduled = await previewThenConfirm(client, workspaceId, 'schedule_interview', slot);
  content(scheduled.applied);
  // A used confirmationId changes nothing: the interview now has its time, so the tool refuses before the confirmation.
  await expectUnconfirmed(
    client,
    workspaceId,
    'schedule_interview',
    { ...slot, confirmationId: scheduled.preview.confirmationId },
    'This interview already has a time or has ended.',
  );

  const invited = await previewThenConfirm(client, workspaceId, 'send_interview_invitation', { interviewId });
  expect(invited.preview.summary).toContain('Nothing is sent until you confirm.');
  content(invited.applied);
  const links = content<{ interviews: { status: string }[] }>(await call(client, 'get_interview_links', { jobId }));
  expect(links.interviews.map((i) => i.status)).toEqual(['Scheduled']);

  // The first candidate is at "interview" with a scheduled Round 1; the other four are where intake put them.
  const after = await written(workspaceId);
  expect(after.stages).toEqual([`${stage} 4`, 'interview 1'].toSorted());
  expect(after.interviews).toEqual([expect.stringMatching(/^scheduled \d{4}-/)]);
  expect(after.requests).toEqual(['sent']);
  expect(after.messages.toSorted()).toEqual(['evidence-request', 'interview-invitation']);
}

test.describe('Host requirements', () => {
  test('Scenario: Host requirements hold', async ({ request, baseURL }) => {
    const mcpUrl = new URL('/api/mcp', baseURL);

    const { authorizationServerUrl, metadata, resourceMetadata } = await discover(mcpUrl);
    expect(resourceMetadata).toMatchObject({ resource: mcpUrl.href, authorization_servers: [baseURL] });
    expect(await (await request.get('/.well-known/oauth-protected-resource')).json()).toEqual(resourceMetadata);
    expect(metadata).toMatchObject({
      issuer: baseURL,
      authorization_endpoint: `${baseURL}/oauth/authorize`,
      token_endpoint: `${baseURL}/oauth/token`,
      registration_endpoint: `${baseURL}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });

    // An unauthenticated initialize starts the host's OAuth flow (RFC 9728).
    const initialize = await request.post('/api/mcp', {
      headers: { Accept: 'application/json, text/event-stream' },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
      },
    });
    expect(initialize.status()).toBe(401);
    expect(initialize.headers()['www-authenticate']).toBe(
      `Bearer resource_metadata="${baseURL}/.well-known/oauth-protected-resource/api/mcp"`,
    );

    // Both hosts' production callbacks are accepted, through a registered client (RFC 7591), up to the consent page; the
    // real host is never reached. A host's CIMD document is fetched from the internet, so it is not used here.
    const authorize = async (client_id: string, redirectUrl: string) => {
      const { authorizationUrl } = await startAuthorization(authorizationServerUrl, {
        metadata,
        clientInformation: { client_id },
        redirectUrl,
        resource: mcpUrl.href,
      });
      return request.get(authorizationUrl.href, { maxRedirects: 0 });
    };
    for (const redirect of [CHATGPT, CLAUDE]) {
      const registered = await request.post('/oauth/register', { data: { redirect_uris: [redirect] } });
      expect(registered.status()).toBe(201);
      const accepted = await authorize((await registered.json()).client_id, redirect);
      expect(accepted.status()).toBe(303);
      expect(accepted.headers()['location']).toContain(`${baseURL}/oauth/consent?`);
    }
    const evil = 'https://evil.credalent.example/cb';
    const unlisted = await request.post('/oauth/register', { data: { redirect_uris: [evil] } });
    expect(unlisted.status()).toBe(400);
    expect(await unlisted.json()).toEqual({ error: 'invalid_redirect_uri' });
    const refused = await authorize(CLIENT_ID, evil);
    expect(refused.status()).toBe(400);
    expect(await refused.json()).toEqual({ error: 'invalid_request' });

    // The token endpoint answers within 10 s. The first request compiles the route under `next dev`, as a deployed
    // build never does, so the second is timed.
    const exchange = () =>
      request.post('/oauth/token', {
        form: {
          grant_type: 'authorization_code',
          code: 'not-a-code',
          client_id: CLIENT_ID,
          redirect_uri: CALLBACK,
          code_verifier: 'e2e-verifier-0123456789-abcdefghijklmnopqrstuvwxyz',
        },
      });
    await exchange();
    const answered = await within10s(exchange);
    expect(answered.status()).toBe(400);
    expect(await answered.json()).toEqual({ error: 'invalid_grant' });
  });
});

test.describe('Journey', () => {
  test('Scenario: OAuth as the hosts do it, then the journey runs from a job draft to a sent invitation', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    // The checker can fail: each kind of contact detail trips it.
    for (const leak of ['ap@example.com', '+971 50 123 4567', 'https://teams.microsoft.com/l/meetup-join/x'])
      expect(() => expectNoContactData({ content: [{ type: 'text', text: leak }] })).toThrow();

    // Base 36: a decimal stamp in the workspace name would read as a phone number to the checker.
    const stamp = Date.now().toString(36);
    const email = `ap+mcp-${stamp}@example.com`;
    const workspace = `Meridian Talent ${stamp}`;
    const { workspaceId, creatorUserId } = await approvedWorkspace(email, workspace);
    await turnConnectorOn(workspaceId, creatorUserId);

    const mcpUrl = new URL('/api/mcp', baseURL);
    const { authorizationServerUrl, metadata, resourceMetadata } = await discover(mcpUrl);
    const { resource } = resourceMetadata;
    expect(resource).toBe(mcpUrl.href);

    const { authorizationUrl, codeVerifier } = await startAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      redirectUrl: CALLBACK,
      state: 'state-mcp',
      resource,
    });
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');

    // The recruiter signs in through the mocked tenant behind the authorization server, then allows the client.
    await page.goto(authorizationUrl.href);
    await signIn(page, { email, name: 'Ayesha Perera' });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Allow Test client to use Credalent as you?' }),
    ).toBeVisible();
    await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'callback' }));
    const [sent] = await Promise.all([
      page.waitForRequest(`${CALLBACK}**`),
      page.getByRole('button', { name: 'Allow' }).click(),
    ]);
    const callback = new URL(sent.url());
    expect(callback.searchParams.get('state')).toBe('state-mcp');
    // SAFETY: mutation check: dropped iss from the authorization response -> "Scenario: OAuth as the hosts do it, then the connector answers as the admin" failed
    expect(callback.searchParams.get('iss')).toBe(metadata.issuer);

    const tokens = await exchangeAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      authorizationCode: callback.searchParams.get('code') ?? '',
      codeVerifier,
      redirectUri: CALLBACK,
      resource,
    });
    // Opaque, not a JWT: its audience is the resource it was issued for, held server-side.
    expect(tokens.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await audienceOf(tokens.access_token)).toBe(resource);

    // A refresh rotates the refresh token; the host carries on with the new pair.
    const refreshed = await refreshAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      refreshToken: tokens.refresh_token ?? '',
      resource,
    });
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
    expect(await audienceOf(refreshed.access_token)).toBe(resource);

    const client = new Client({ name: 'credalent-e2e', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${refreshed.access_token}` } },
      }),
    );
    try {
      expect((await call(client, 'whoami')).structuredContent).toEqual({
        name: 'Ayesha Perera',
        role: 'Workspace admin',
        workspace,
      });
      expect((await call(client, 'list_jobs')).structuredContent).toMatchObject({ jobs: [] });
      await test.step('Scenario: The journey runs from a job draft to a sent invitation', () =>
        journey(client, page, workspaceId, creatorUserId));
    } finally {
      await client.close();
    }

    // Last: the old refresh token is refused, and presenting it twice revokes the grant, so later steps go above this.
    await expect(
      refreshAuthorization(authorizationServerUrl, {
        metadata,
        clientInformation,
        refreshToken: tokens.refresh_token ?? '',
        resource,
      }),
    ).rejects.toBeInstanceOf(InvalidGrantError);
  });
});
