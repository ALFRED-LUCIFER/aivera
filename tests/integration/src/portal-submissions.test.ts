import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAiClient, fakeProvider } from '@credalent/ai';
import { createAssessmentHandlers } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import type { CandidatesContract } from '@credalent/candidates';
import {
  createCandidates,
  createContactRecorder,
  nameUnnamedPerson,
  readPersonAsSystem,
} from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db, type Envelope } from '@credalent/db';
import { createConsumer, type Delivery, type Handler } from '@credalent/db/consumer';
import { createRelay } from '@credalent/db/relay';
import type { EvidenceContract, EvidencePortal, RecordEvidenceInput } from '@credalent/evidence';
import {
  createEvidence,
  createEvidenceMappingHandlers,
  createEvidencePortal,
  createFileReadHandlers,
  createRequestAnsweredHandler,
  readEvidenceForJobAsSystem,
} from '@credalent/evidence/composition';
import type { FilesContract } from '@credalent/files';
import { createCleanFileReader, createFiles, createPortalUploads, type BlobStore } from '@credalent/files/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createAiTokenBudget, createWorkspaces, workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { failUnmocked } from './unmocked.ts';

// AIV-P1-042 acceptance scenarios against real PostgreSQL as aivera_app: what Sara sends on the upload portal becomes
// evidence, is mapped only to what was asked, re-assesses her, and is deleted on her request. The worker's handlers run
// as the worker wires them, fed by the relay; Blob storage is in memory, Document Intelligence is msw, and the model is
// the fake one. The jobs and intake reads are stubbed (their own tests cover them). Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const NOW = new Date('2026-11-20T09:00:00.000Z');
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const RUBRIC = '0190d4a2-0000-7000-8000-0000000a0001';
const LLM = '0190d4a2-0000-7000-8000-0000000c0e01';
const COST = '0190d4a2-0000-7000-8000-0000000c0e02';
const ARABIC = '0190d4a2-0000-7000-8000-0000000c0e03';
const DI = 'https://docintel.credalent.example';
const PDF = 'application/pdf';
const COST_CLAIM = 'I cut cost per request by 40%.';
const ARABIC_CLAIM = 'I built a Gulf Arabic evaluation set for our assistant.';
const EXPORT_LINE = 'Cost per request fell from 0.042 to 0.025 USD after caching';

const competencies = [
  { id: LLM, name: 'LLM systems in production', weightPercent: 50 },
  { id: COST, name: 'Cost and reliability', weightPercent: 30 },
  { id: ARABIC, name: 'Arabic and bilingual NLP', weightPercent: 20 },
].map((c) => ({ ...c, evidenceExpected: 'Work someone can inspect.', levelNeeded: 2, type: 'mandatory' as const }));

/** The fake model's mapping: S1 is Sara's CV, S2 her dashboard export. The export's LLM link is outside the ask. */
const mapAnswer = JSON.stringify({
  links: [
    {
      competencyId: COST,
      strength: 'medium',
      label: 'submitted',
      level: 3,
      limit: 'A dashboard export: the numbers, not how the cut was made.',
      citations: [{ sourceId: 'S2', quote: EXPORT_LINE }],
    },
    {
      competencyId: LLM,
      strength: 'medium',
      label: 'submitted',
      level: 3,
      limit: 'A dashboard export only.',
      citations: [{ sourceId: 'S2', quote: EXPORT_LINE }],
    },
    {
      competencyId: COST,
      strength: 'supporting',
      label: 'claim',
      level: 3,
      limit: 'A claim until a document or a second source supports it.',
      citations: [{ sourceId: 'S1', quote: COST_CLAIM }],
    },
    {
      competencyId: ARABIC,
      strength: 'supporting',
      label: 'claim',
      level: 3,
      limit: 'A claim until a document or a second source supports it.',
      citations: [{ sourceId: 'S1', quote: ARABIC_CLAIM }],
    },
  ],
  changes: [],
});

/** AIV-P1-286: a note on the upload page, which the fake model calls submitted, Medium, at level 3 for Cost. */
const NOTE = 'I added a response cache in front of the model and cut the cost per request.';
const noteAnswer = JSON.stringify({
  links: [
    {
      competencyId: COST,
      strength: 'medium',
      label: 'submitted',
      level: 3,
      limit: 'A note.',
      citations: [{ sourceId: 'S2', quote: NOTE }],
    },
    ...JSON.parse(mapAnswer).links.slice(2),
  ],
  changes: [],
});

/** Before she sends anything, or after it is deleted, the model sees her CV alone. */
const cvAnswer = JSON.stringify({
  links: JSON.parse(mapAnswer).links.slice(2),
  changes: [],
});

const docintel = setupServer(
  http.post(`${DI}/documentintelligence/documentModels/prebuilt-layout:analyze`, () =>
    HttpResponse.json(null, {
      status: 202,
      headers: {
        'operation-location': `${DI}/documentintelligence/documentModels/prebuilt-layout/analyzeResults/x?api-version=2024-11-30`,
      },
    }),
  ),
  http.get(`${DI}/documentintelligence/documentModels/prebuilt-layout/analyzeResults/:id`, () =>
    HttpResponse.json({
      status: 'succeeded',
      analyzeResult: {
        apiVersion: '2024-11-30',
        modelId: 'prebuilt-layout',
        content: EXPORT_LINE,
        pages: [
          {
            pageNumber: 1,
            angle: 0,
            width: 8.2639,
            height: 11.6944,
            unit: 'inch',
            words: [],
            lines: [
              {
                content: EXPORT_LINE,
                polygon: [1, 0, 7, 0, 7, 0.15, 1, 0.15],
                spans: [{ offset: 0, length: EXPORT_LINE.length }],
              },
            ],
            spans: [{ offset: 0, length: EXPORT_LINE.length }],
          },
        ],
        styles: [],
      },
    }),
  ),
);

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let relayDb: Db;
let workspaces: WorkspacesContract;
let candidates: CandidatesContract;
let evidence: EvidenceContract;
let files: FilesContract;
let uploads: ReturnType<typeof createPortalUploads>;
let portal: EvidencePortal;
let consumer: ReturnType<typeof createConsumer>;
let w1: string;
let w2: string;
const stored = new Map<string, { data: Buffer; contentType: string }>();
const blobs: BlobStore = {
  uploadUrl: async (path) => `https://blob.credalent.example/${path}`,
  readUrl: async (path) => `https://blob.credalent.example/${path}`,
  read: async (path) => {
    const blob = stored.get(path);
    return blob ? { size: blob.data.length, contentType: blob.contentType, data: blob.data } : null;
  },
  write: async (path, data, contentType) => void stored.set(path, { data, contentType }),
  delete: async (path) => void stored.delete(path),
};

const approvedRubric = async () => ({
  id: RUBRIC,
  competencies: competencies.map((competency) => ({ ...competency, packKey: null })),
});
const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId: ALEX }, workspaceId, fn);
const rows = <T extends Record<string, unknown>>(workspaceId: string, query: ReturnType<typeof sql>) =>
  withWorkspace(app, workspaceId, async (tx) => [...(await tx.execute<T>(query))]);

const claims = (candidateId: string): RecordEvidenceInput => ({
  candidateId,
  source: { kind: 'cv', label: 'CV', url: null, blobFileId: null, capturedAt: NOW, checkedAt: null, checkMethod: null },
  // As a CV parse records them: unlinked, so mapping links them, and the request asks about the mapped lines.
  items: [[COST_CLAIM], [ARABIC_CLAIM]].map(([excerpt = '']) => ({
    excerpt,
    excerptSpan: null,
    provenance: 'claim' as const,
    strength: 'supporting' as const,
    limit: 'A claim until a document or a second source supports it.',
  })),
  synthetic: true,
});

/** A request sent to the candidate for Senior AI Engineer, and its link's token. */
async function sent(candidateId: string) {
  const draft = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId, jobId: JOB }));
  const { portalToken } = await as(w1, (ctx) =>
    evidence.sendRequest(ctx, draft.id, { message: 'Hi, a link please.', followUp: false }, async () => ({
      messageId: crypto.randomUUID(),
    })),
  );
  return { requestId: draft.id, token: portalToken };
}

/** The browser's steps through the link: the upload ticket, the PUT into quarantine, then the dev settle. */
async function upload(token: string): Promise<string> {
  const data = Buffer.from('%PDF-1.7 synthetic dashboard export');
  const done = await portal.withToken(token, async ({ tx, workspaceId, request }) => {
    const u = { tx, workspaceId, userId: request.id };
    const ticket = await uploads.requestUpload(
      u,
      { fileName: 'cost-dashboard.pdf', contentType: PDF, size: data.length },
      10,
    );
    stored.set(`uploads-quarantine/w/${workspaceId}/${ticket.fileId}`, { data, contentType: PDF });
    return ticket.fileId;
  });
  const fileId = done?.value ?? '';
  const settled = await portal.withToken(token, ({ tx, workspaceId, request }) =>
    uploads.complete({ tx, workspaceId, userId: request.id }, fileId),
  );
  expect(settled?.value).toBe('clean');
  return fileId;
}

/** Relays the evidence and files outboxes and delivers each envelope to the worker's handlers, until none is left. */
async function pump() {
  const handled = new Set<string>();
  for (let pass = 0; pass < 10; pass++) {
    const batch: Envelope[] = [];
    await createRelay({
      db: relayDb,
      schemas: ['evidence', 'files'],
      queueFor: () => 'worker',
      send: async (_queue, envelope) => void batch.push(envelope),
      now: () => NOW,
    })();
    if (!batch.length) return handled;
    for (const envelope of batch) {
      const settled: string[] = [];
      const delivery: Delivery = {
        body: envelope,
        deliveryCount: 1,
        complete: async () => void settled.push('complete'),
        abandon: async () => void settled.push('abandon'),
        deadLetter: async (reason) => void settled.push(reason),
      };
      await consumer.handle(delivery);
      // Events nothing here handles (sent, opened) are dead-lettered as unknown; every other one must complete.
      if (settled[0] !== 'unknown event type') {
        expect(settled, envelope.type).toEqual(['complete']);
        handled.add(envelope.type);
      }
    }
  }
  return handled;
}

const portalSources = (candidateId: string) =>
  rows<{ id: string; kind: string }>(
    w1,
    sql`select id, kind from evidence.source where candidate_id = ${candidateId} and kind = 'portal_submission'`,
  );
/** Portal submission rows as the workspace sees them under row-level security alone: no workspace filter. */
const count = (workspaceId: string) =>
  rows<{ n: number }>(workspaceId, sql`select count(*)::int as n from evidence.portal_submission`);
const results = (candidateId: string) =>
  rows<{
    backed_score: number;
    competencies: { competencyId: string; proven: { level: number }; claimedLevel: number }[];
  }>(
    w1,
    sql`select backed_score, competencies from assessment.result where candidate_id = ${candidateId}
      order by assessed_at, id`,
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 4 });
  relayDb = createDb(urlFor('aivera_relay'), { max: 1 });
  const audit = createAudit(app);
  workspaces = createWorkspaces(app, audit);
  candidates = createCandidates(workspaces, () => NOW);
  evidence = createEvidence(
    workspaces,
    audit,
    () => NOW,
    async (_ctx, _candidateId, jobId) => ({ jobId }),
  );
  files = createFiles({ db: app, workspaces, audit, blobs, malwareScanning: false, now: () => NOW });
  uploads = createPortalUploads({ db: app, blobs, malwareScanning: false, now: () => NOW });
  portal = createEvidencePortal({
    db: app,
    readPerson: readPersonAsSystem,
    readJobTitle: async () => 'Senior AI Engineer',
    readCompetencies: async () => competencies,
    cleanPortalFile: (tx, workspaceId, requestId, fileId) =>
      uploads.isClean({ tx, workspaceId, userId: requestId }, fileId),
    workspaceActive: workspaceActiveAsSystem,
    deletePortalFiles: (tx, workspaceId, requestId) => uploads.deleteUploads({ tx, workspaceId, userId: requestId }),
    audit,
    now: () => NOW,
  });
  const applications = {
    jobsForCandidate: async () => [JOB],
    candidatesForJob: async () => [],
    submittedToClient: async () => false,
  };
  const scheduler = { schedule: async () => '1', cancel: async () => undefined };
  const handlers: Handler<unknown>[] = [
    createRequestAnsweredHandler({ now: () => NOW }) as Handler<unknown>,
    ...createFileReadHandlers({
      db: app,
      documentIntelligence: { endpoint: DI, token: async () => 'synthetic-entra-token', wait: async () => undefined },
      ai: createAiClient({ provider: fakeProvider(), budget: createAiTokenBudget(app) }),
      readCleanFile: createCleanFileReader(blobs),
      recordContact: createContactRecorder(),
      readPerson: readPersonAsSystem,
      namePerson: nameUnnamedPerson,
      audit,
      scheduler,
      now: () => NOW,
    }),
    ...createEvidenceMappingHandlers({
      db: app,
      ai: createAiClient({
        provider: fakeProvider({
          completion: cvAnswer,
          fixtures: [
            { when: EXPORT_LINE, completion: mapAnswer },
            { when: NOTE, completion: noteAnswer },
          ],
        }),
        budget: { spentToday: async () => ({ spent: 0, limit: 10_000_000 }), add: async () => {} },
        sleep: async () => {},
      }),
      approvedRubric,
      applications,
      readPerson: readPersonAsSystem,
      scheduler,
      now: () => NOW,
    }).filter((h) => h.event.type !== 'RubricApproved.v1'),
    ...createAssessmentHandlers({
      audit,
      approvedRubric,
      evidenceForJob: readEvidenceForJobAsSystem,
      applications,
      // No model here: the first pass (AIV-P1-020) records no line, which these scenarios do not read.
      identifiersOf: async () => null,
      now: () => NOW,
    }).filter((h) => h.event.type === 'EvidenceMapped.v1'),
  ];
  consumer = createConsumer({ db: app, queue: 'worker', handlers, now: () => NOW });
  const create = (name: string) =>
    workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX });
  w1 = (await create('Demo hiring team')).id;
  w2 = (await create('Gulf Talent Partners')).id;
  // Only once Testcontainers is up: msw patches Node's HTTP stack, which its Docker API calls go through.
  docintel.listen({ onUnhandledFrame: failUnmocked(DI) });
});

afterAll(async () => {
  docintel.close();
  await app?.$client.end();
  await relayDb?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Feature: Portal submissions become evidence (AIV-P1-042)', () => {
  let sara: string;
  let requestId: string;
  let token: string;
  let fileId: string;

  beforeAll(async () => {
    sara = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Sara Al Qahtani',
        identifiers: [{ type: 'email', value: 'sara.al.qahtani@example.com' }],
        synthetic: true,
      });
      return created.personId;
    });
    await as(w1, (ctx) => evidence.recordEvidence(ctx, claims(sara)));
    // Her CV claims mapped and assessed once, before she answers: the snapshot the new one is compared with.
    await pump();
    ({ requestId, token } = await sent(sara));
    fileId = await upload(token);
  });

  it('Scenario: A submitted dashboard export, and Cannot share becomes an interview probe: answered → sources → mapped → new snapshot', async () => {
    const before = await results(sara);
    expect(before.length).toBeGreaterThan(0);
    expect(
      await portal.saveAnswers(
        token,
        [
          { competencyId: COST, link: null, fileId, interview: false },
          { competencyId: ARABIC, link: null, fileId: null, interview: true },
        ],
        true,
      ),
    ).toBe('sent');
    // Nothing is on My desk until what she sent has been read.
    const handled = await pump();
    expect([...handled]).toEqual(
      expect.arrayContaining([
        'EvidenceRequestAnswered.v1',
        'DocumentReadRequested.v1',
        'EvidenceRecorded.v1',
        'EvidenceMappingRequested.v1',
        'EvidenceMapped.v1',
      ]),
    );

    // One portal_submission source, read as Candidate-submitted: recorded, never "verified".
    const [source] = await portalSources(sara);
    expect(source?.kind).toBe('portal_submission');
    const items = await rows<{ provenance: string; mapping_id: string | null }>(
      w1,
      sql`select provenance, mapping_id from evidence.item where source_id = ${source?.id ?? ''}`,
    );
    expect(items.filter((i) => i.mapping_id === null).map((i) => i.provenance)).toEqual(['submitted']);
    expect(items.some((i) => i.provenance === 'corroborated')).toBe(false);

    // Mapped only to "Cost and reliability", the competency its ask named; the model's LLM link was dropped.
    const mapped = await as(w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    const fromExport = mapped.filter((i) => i.sourceId === source?.id);
    expect(fromExport.flatMap((i) => i.competencies.map((c) => c.competencyId))).toEqual([COST]);

    // "I cannot share this": her Arabic claim is "To check in interview" at Claim only.
    // SAFETY: mutation check: removed the `awaitDefence(...)` call from mapEvidence -> this test failed (still 'claim')
    const arabic = mapped.filter((i) => i.competencies.some((c) => c.competencyId === ARABIC));
    expect(arabic.map((i) => [i.provenance, i.strength])).toEqual([['awaiting-defence', 'claim']]);

    // Re-assessed: a new snapshot, the Arabic backed level still 0, and nothing backed outside what she was asked.
    // Two runs: the interview choice is mapped at once, the export once it is read.
    const after = await results(sara);
    expect(after.length).toBeGreaterThan(before.length);
    const latest = after.at(-1);
    const arabicResult = latest?.competencies.find((c) => c.competencyId === ARABIC);
    expect(arabicResult?.proven.level).toBe(0);
    expect(arabicResult?.claimedLevel).toBe(3);
    // Her backed score can rise only by what the export backs: every competency but Cost and reliability is as it was.
    const earlier = before.at(-1);
    for (const c of latest?.competencies ?? [])
      if (c.competencyId !== COST)
        expect(c.proven.level, c.competencyId).toBe(
          earlier?.competencies.find((e) => e.competencyId === c.competencyId)?.proven.level,
        );
    expect(latest?.backed_score).toBeGreaterThanOrEqual(earlier?.backed_score ?? 0);
  });

  it('Scenario: The recruiter is told: once processing finishes, the request is on her desk list, with no file refused', async () => {
    const answered = await as(w1, (ctx) => evidence.listAnsweredRequests(ctx));
    expect(answered.map((a) => [a.requestId, a.candidateId, a.jobId])).toEqual([[requestId, sara, JOB]]);
    expect(await as(w1, (ctx) => files.refusedUploadCounts(ctx, [requestId]))).toEqual(new Map());
    // Another workspace sees nothing of it.
    expect(await as(w2, (ctx) => evidence.listAnsweredRequests(ctx))).toEqual([]);
  });

  // SAFETY: mutation check: dropped ENABLE ROW LEVEL SECURITY and the tenant policy from migration 0041 -> this test failed
  it('the new table holds its rows behind row-level security: another workspace reads none with no workspace filter', async () => {
    expect((await count(w1))[0]?.n).toBe(1);
    expect((await count(w2))[0]?.n).toBe(0);
  });

  it('a second delivery of the answer does nothing more', async () => {
    const [envelope] = await admin.execute<{ id: string; type: string; payload: unknown }>(
      sql`select id, type, payload from evidence.outbox where type = 'EvidenceRequestAnswered.v1' limit 1`,
    );
    await rows(w1, sql`delete from evidence.inbox where consumer = 'evidence.request.answered'`);
    await withWorkspace(app, w1, (tx) =>
      createRequestAnsweredHandler({ now: () => NOW }).handle(
        tx,
        envelope?.payload as { requestId: string; candidateId: string; jobId: string },
        { workspaceId: w1 } as Envelope,
      ),
    );
    expect(await portalSources(sara)).toHaveLength(1);
  });

  it('Scenario: Deletion on request: the files and their evidence are deleted, she is re-assessed without them, and the audit log has no contents', async () => {
    const [source] = await portalSources(sara);
    const before = await results(sara);
    const blobPath = (
      await rows<{ blob_path: string }>(w1, sql`select blob_path from files.file where id = ${fileId}`)
    )[0]?.blob_path;
    expect(blobPath && stored.has(blobPath)).toBe(true);

    // The page for her link offers the deletion; then she asks for it.
    expect((await portal.openPortal(token))?.answered).toBe(true);
    expect(await portal.deleteSubmission(token)).toBe('deleted');

    expect(await portalSources(sara)).toEqual([]);
    const left = await rows<{ n: number }>(
      w1,
      sql`select (select count(*) from evidence.item where source_id = ${source?.id ?? ''})
        + (select count(*) from evidence.document_read where source_id = ${source?.id ?? ''})
        + (select count(*) from evidence.request_answer where request_id = ${requestId})
        + (select count(*) from files.file where id = ${fileId}) as n`,
    );
    expect(Number(left[0]?.n)).toBe(0);
    expect(blobPath && stored.has(blobPath)).toBe(false);
    // The page now says it was deleted.
    expect((await portal.openPortal(token))?.answers).toEqual([]);

    const [entry] = await admin.execute<{ actor_type: string; actor_id: string; after: unknown; note: string | null }>(
      sql`select actor_type, actor_id, after, note from audit.entry where action = 'evidence_request.submission_deleted'`,
    );
    expect(entry).toMatchObject({
      actor_type: 'candidate',
      actor_id: sara,
      after: { sources: 1, files: 1, answers: 2, otherRequestLines: 0 },
    });
    expect(JSON.stringify(entry)).not.toMatch(/0\.042|dashboard|cost-dashboard|Gulf/i);

    // Re-assessed without them: a new snapshot citing nothing of the submission.
    await pump();
    expect((await results(sara)).length).toBe(before.length + 1);
    const evidenceNow = await as(w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    expect(evidenceNow.some((i) => i.sourceId === source?.id)).toBe(false);
    // With her answers gone, so is the interview choice: the Arabic claim is a claim again.
    expect(
      evidenceNow.filter((i) => i.competencies.some((c) => c.competencyId === ARABIC)).map((i) => i.provenance),
    ).toEqual(['claim']);
    // Gone from My desk: nothing she sent is left to look at.
    expect(await as(w1, (ctx) => evidence.listAnsweredRequests(ctx))).toEqual([]);
    // Asked again: nothing is left, so nothing changes and nothing more is audited.
    expect(await portal.deleteSubmission(token)).toBe('deleted');
    const audits = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from audit.entry where action = 'evidence_request.submission_deleted'`,
    );
    expect(audits[0]?.n).toBe(1);
  });

  it("a person's close neither drops what was sent nor ends the candidate's right to delete it", async () => {
    const daniel = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Daniel Novak',
        identifiers: [{ type: 'email', value: 'daniel.novak@example.com' }],
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, claims(created.personId));
      return created.personId;
    });
    await pump();
    const request = await sent(daniel);
    const file = await upload(request.token);
    expect(
      await portal.saveAnswers(
        request.token,
        [
          { competencyId: COST, link: null, fileId: file, interview: false },
          { competencyId: ARABIC, link: null, fileId: null, interview: true },
        ],
        true,
      ),
    ).toBe('sent');
    // Closed before the worker ran: the answers are still turned into evidence.
    await as(w1, (ctx) => evidence.closeRequest(ctx, request.requestId));
    await pump();
    expect(await portalSources(daniel)).toHaveLength(1);
    // And the link still offers, and makes, the deletion.
    expect((await portal.openPortal(request.token))?.answered).toBe(true);
    expect(await portal.deleteSubmission(request.token)).toBe('deleted');
    expect(await portalSources(daniel)).toEqual([]);
  });

  // SAFETY: mutation check: `when === 'answered'` gate in portal scoped() made to run work for any live request -> this test failed (a waiting link deleted)
  it('a link not yet answered, or another workspace’s, deletes nothing', async () => {
    const youssef = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Youssef Aziz',
        identifiers: [{ type: 'email', value: 'youssef.aziz@example.com' }],
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, claims(created.personId));
      return created.personId;
    });
    await pump();
    const waiting = await sent(youssef);
    expect(await portal.deleteSubmission(waiting.token)).toBeNull();
    expect(await portal.deleteSubmission('A'.repeat(43))).toBeNull();
  });

  it('Scenario: Infected upload: it is never taken as an answer, and the recruiter is told how many files the scan refused', async () => {
    const huda = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Huda Al Mansoori',
        identifiers: [{ type: 'email', value: 'huda.al.mansoori@example.com' }],
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, claims(created.personId));
      return created.personId;
    });
    await pump();
    const request = await sent(huda);
    const data = Buffer.from('%PDF-1.7 synthetic');
    const infected = await portal.withToken(request.token, async ({ tx, workspaceId, request: r }) => {
      const ticket = await uploads.requestUpload(
        { tx, workspaceId, userId: r.id },
        { fileName: 'notes.pdf', contentType: PDF, size: data.length },
        10,
      );
      return ticket.fileId;
    });
    const infectedId = infected?.value ?? '';
    // Defender's verdict, as the files module settles it.
    await rows(w1, sql`update files.file set status = 'infected' where id = ${infectedId}`);
    expect(
      await portal.saveAnswers(
        request.token,
        [
          { competencyId: COST, link: null, fileId: infectedId, interview: false },
          { competencyId: ARABIC, link: null, fileId: null, interview: true },
        ],
        true,
      ),
    ).toBe('invalid');
    expect(
      await portal.saveAnswers(
        request.token,
        [
          { competencyId: COST, link: 'https://work.credalent.example/huda/cost', fileId: null, interview: false },
          { competencyId: ARABIC, link: null, fileId: null, interview: true },
        ],
        true,
      ),
    ).toBe('sent');
    await pump();
    const sources = await rows<{ blob_file_id: string | null }>(
      w1,
      sql`select blob_file_id from evidence.source where candidate_id = ${huda} and kind = 'portal_submission'`,
    );
    expect(sources.map((s) => s.blob_file_id)).toEqual([null]);
    expect(await as(w1, (ctx) => files.refusedUploadCounts(ctx, [request.requestId]))).toEqual(
      new Map([[request.requestId, 1]]),
    );
  });
});

describe('Scenario: The upload page note (AIV-P1-286)', () => {
  // SAFETY: mutation check: wrote the note's item as provenance 'submitted', strength 'medium' in ingestAnswered -> this
  // test failed (the item was not a claim)
  it('Lukas writes a note for Cost and reliability and sends: it is stored as his answer, labelled a claim, and counts zero', async () => {
    const lukas = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Lukas Schmidt',
        identifiers: [{ type: 'email', value: 'lukas.schmidt@example.com' }],
        synthetic: true,
      });
      return created.personId;
    });
    await as(w1, (ctx) => evidence.recordEvidence(ctx, claims(lukas)));
    await pump();
    const before = (await results(lukas)).at(-1);
    const request = await sent(lukas);
    // Trimmed on the way in; a note alone answers the item.
    expect(
      await portal.saveAnswers(
        request.token,
        [
          { competencyId: COST, link: null, fileId: null, interview: false, note: NOTE },
          { competencyId: ARABIC, link: null, fileId: null, interview: true },
        ],
        true,
      ),
    ).toBe('sent');
    await pump();
    const answers = await rows<{ note: string | null }>(
      w1,
      sql`select note from evidence.request_answer where request_id = ${request.requestId} and competency_id = ${COST}`,
    );
    expect(answers.map((a) => a.note)).toEqual([NOTE]);
    const [source] = await portalSources(lukas);
    const items = await rows<{ excerpt: string; provenance: string; strength: string; mapping_id: string | null }>(
      w1,
      sql`select excerpt, provenance, strength, mapping_id from evidence.item where source_id = ${source?.id ?? ''}`,
    );
    expect(items.filter((i) => i.mapping_id === null).map((i) => [i.excerpt, i.provenance, i.strength])).toEqual([
      [NOTE, 'claim', 'claim'],
    ]);
    // Mapped as a claim, never backed: the model's "submitted, Medium" is settled to a claim.
    const mapped = await as(w1, (ctx) => evidence.listEvidenceForCandidate(ctx, lukas, JOB));
    const fromNote = mapped.filter((i) => i.sourceId === source?.id);
    expect(fromNote.every((i) => i.provenance === 'claim')).toBe(true);
    const latest = (await results(lukas)).at(-1);
    expect(latest?.backed_score).toBe(before?.backed_score);
    expect(latest?.competencies.find((c) => c.competencyId === COST)?.proven.level).toBe(
      before?.competencies.find((c) => c.competencyId === COST)?.proven.level,
    );
  });

  it('a note over 2,000 characters is refused and nothing is saved', async () => {
    const priya = await as(w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Priya Nair',
        identifiers: [{ type: 'email', value: 'priya.nair@example.com' }],
        synthetic: true,
      });
      return created.personId;
    });
    await as(w1, (ctx) => evidence.recordEvidence(ctx, claims(priya)));
    await pump();
    const request = await sent(priya);
    expect(
      await portal.saveAnswers(
        request.token,
        [{ competencyId: COST, link: null, fileId: null, interview: false, note: 'x'.repeat(2001) }],
        false,
      ),
    ).toBe('invalid');
    expect(await rows(w1, sql`select 1 from evidence.request_answer where request_id = ${request.requestId}`)).toEqual(
      [],
    );
  });
});
