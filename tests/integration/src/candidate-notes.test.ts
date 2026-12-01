import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { CandidateError, type CandidatesContract } from '@credalent/candidates';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { createEvidenceRecords } from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { applicationRecords, createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import type { JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-208 against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005): team notes on a
// candidate for a job, wired as apps/web/src/server/people.ts wires them. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const id = (n: number) => `0190d4a2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const AYESHA = id(0xa1); // creates Meridian Talent: its admin
const HASSAN = id(0xa2); // hiring owner granted Senior AI Engineer only
const LINA = id(0xa3); // interviewer granted Senior AI Engineer only
const OMAR = id(0xa4); // creates Gulf Talent Partners
const NOOR = id(0xa5); // a recruiter in Gulf Talent Partners
const NOW = new Date('2026-12-01T09:00:00.000Z');
const BODY = 'Phone screen: available from January.';

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let candidates: CandidatesContract;
let w1: string;
let w2: string;
let sae: string;
let qa: string;
let sara: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

/** The candidates module as apps/web wires it, with `record` replaceable to watch or fail the audit write. */
const wire = (record: AuditContract['record'] = (ctx, entry) => audit.record(ctx, entry)) =>
  createCandidates(workspaces, () => NOW, {
    audit: { record },
    applications: applicationRecords,
    evidence: createEvidenceRecords(),
    candidateJob: createCandidateJobResolver(jobs),
  });

const add = (userId: string, jobId: string, body = BODY, via = candidates) =>
  as(userId, w1, (ctx) => via.addNote(ctx, { candidateId: sara, jobId, body }));

const row = async (noteId: string) =>
  (
    await admin.execute<{ body: string | null; deleted_at: string | null }>(
      sql`select body, deleted_at from candidates.note where id = ${noteId}`,
    )
  )[0];

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit, () => NOW);
  candidates = wire();

  const workspace = (name: string, creatorUserId: string) =>
    workspaces
      .createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })
      .then((w) => w.id);
  w1 = await workspace('Meridian Talent', AYESHA);
  w2 = await workspace('Gulf Talent Partners', OMAR);
  const job = (title: string) =>
    as(AYESHA, w1, (ctx) =>
      jobs.createJob(ctx, {
        title,
        jobType: 'ai_llm_engineering',
        hiringOwnerUserId: null,
        description: `${title}, synthetic demo job.`,
        synthetic: true,
      }),
    ).then((j) => j.id);
  sae = await job('Senior AI Engineer');
  qa = await job('QA Automation Engineer');
  const apply = (jobId: string) =>
    as(AYESHA, w1, (ctx) =>
      intake.receiveApplication(ctx, {
        jobId,
        person: {
          displayName: 'Sara Al Qahtani',
          identifiers: [{ type: 'email', value: 'sara.alqahtani@example.com' }],
          synthetic: true,
        },
        source: 'linkedin',
      }),
    );
  sara = (await apply(sae)).personId;
  await apply(qa);
  await withWorkspace(app, w1, (tx) =>
    tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status) values
      (${w1}, ${HASSAN}, 'hiring_owner', 'active'), (${w1}, ${LINA}, 'interviewer', 'active')`),
  );
  await withWorkspace(app, w2, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w2}, ${NOOR}, 'recruiter', 'active')`,
    ),
  );
  for (const userId of [HASSAN, LINA])
    await as(AYESHA, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId, jobId: sae }));
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Adding a note shows it with its author and time', () => {
  it('lists the note first, by its author, and audits candidate_note.added with the note id and job id, never the text', async () => {
    const first = await add(AYESHA, sae, 'Referee call booked.');
    const { noteId } = await add(AYESHA, sae, `  ${BODY}\n`);
    const notes = await as(AYESHA, w1, (ctx) => candidates.listNotes(ctx, sara, sae));
    expect(notes.slice(0, 2).map((n) => n.id)).toEqual([noteId, first.noteId]);
    expect(notes[0]).toMatchObject({ id: noteId, body: BODY, authorUserId: AYESHA, jobId: sae, createdAt: NOW });

    const entries = await audit.listFor(w1, { type: 'candidate_note', id: noteId });
    expect(entries).toEqual([
      expect.objectContaining({
        action: 'candidate_note.added',
        actor: { type: 'user', id: AYESHA },
        occurredAt: NOW,
        after: { jobId: sae, candidateId: sara },
      }),
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/Phone|January/);
  });

  // SAFETY: mutation check: moved the audit before insertNote in addNote -> this test failed (no note when audited)
  it('the audit entry is the last write, in the same transaction: a failed audit stores nothing', async () => {
    const seen: number[] = [];
    const failing = wire(async (ctx) => {
      const [n] = await ctx.tx.execute<{ n: number }>(
        sql`select count(*)::int as n from candidates.note where body = 'Audit last check.'`,
      );
      seen.push(n?.n ?? 0);
      throw new Error('audit unavailable');
    });
    await expect(add(AYESHA, sae, 'Audit last check.', failing)).rejects.toThrow('audit unavailable');
    expect(seen).toEqual([1]);
    expect(await admin.execute(sql`select 1 from candidates.note where body = 'Audit last check.'`)).toHaveLength(0);
  });
});

/** Rows a note could touch: the candidates outbox (events other modules read), the notes and the audit log. */
const written = async () =>
  (
    await admin.execute<{ outbox: number; notes: number; entries: number }>(sql`
    select (select count(*)::int from candidates.outbox) as outbox,
           (select count(*)::int from candidates.note) as notes,
           (select count(*)::int from audit.entry) as entries`)
  )[0];

describe('Scenario: A note is not evidence', () => {
  it('adding a note writes the note and its audit entry only: no event, nothing for the assessment to read', async () => {
    const before = await written();
    await add(AYESHA, sae, 'Strong on retrieval, by her account.');
    expect(await written()).toEqual({
      ...before,
      notes: (before?.notes ?? 0) + 1,
      entries: (before?.entries ?? 0) + 1,
    });
  });
});

describe("Scenario: The job's team reads the note, other jobs do not", () => {
  it('Hassan, granted Senior AI Engineer, sees the note; the QA Automation Engineer list does not hold it', async () => {
    const { noteId } = await add(AYESHA, sae, 'Team read check.');
    expect((await as(HASSAN, w1, (ctx) => candidates.listNotes(ctx, sara, sae))).map((n) => n.id)).toContain(noteId);
    expect((await as(LINA, w1, (ctx) => candidates.listNotes(ctx, sara, sae))).map((n) => n.id)).toContain(noteId);
    expect((await as(AYESHA, w1, (ctx) => candidates.listNotes(ctx, sara, qa))).map((n) => n.id)).not.toContain(noteId);
  });
});

describe('Scenario Outline: Job scope is enforced on the server', () => {
  // SAFETY: mutation check: removed `await authorize(ctx, action, resource ?? undefined)` from notes.ts `job`
  // -> this test and the next failed (Hassan reached the QA notes)
  it('Hassan listing notes on QA Automation Engineer, which he is not granted, is refused', async () => {
    await expect(as(HASSAN, w1, (ctx) => candidates.listNotes(ctx, sara, qa))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      as(LINA, w1, (ctx) => candidates.addNote(ctx, { candidateId: sara, jobId: qa, body: BODY })),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Hassan adding a note on a job the candidate did not apply to (no job) is refused', async () => {
    await expect(
      as(HASSAN, w1, (ctx) => candidates.addNote(ctx, { candidateId: sara, jobId: id(0xdead), body: BODY })),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a recruiter in Gulf Talent Partners listing Sara's notes on Senior AI Engineer is refused as not found", async () => {
    await expect(as(NOOR, w2, (ctx) => candidates.listNotes(ctx, sara, sae))).rejects.toMatchObject({
      code: 'person_not_found',
    });
  });
});

describe('Scenario: Only the author deletes a note', () => {
  // SAFETY: mutation check: dropped `if (note.authorUserId !== ctx.userId) throw new ForbiddenError()` -> this test
  // failed (Hassan's delete went through)
  it("Hassan's delete is refused and the note stays; Ayesha's clears the text and audits candidate_note.deleted", async () => {
    const { noteId } = await add(AYESHA, sae, 'Delete check.');
    await expect(as(HASSAN, w1, (ctx) => candidates.deleteNote(ctx, noteId))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await row(noteId))?.body).toBe('Delete check.');

    await as(AYESHA, w1, (ctx) => candidates.deleteNote(ctx, noteId));
    expect(await row(noteId)).toMatchObject({ body: null, deleted_at: expect.anything() });
    expect((await as(AYESHA, w1, (ctx) => candidates.listNotes(ctx, sara, sae))).map((n) => n.id)).not.toContain(
      noteId,
    );
    const entries = await audit.listFor(w1, { type: 'candidate_note', id: noteId });
    expect(entries.map((e) => e.action)).toEqual(['candidate_note.added', 'candidate_note.deleted']);
    expect(JSON.stringify(entries)).not.toMatch(/Delete check/);

    await expect(as(AYESHA, w1, (ctx) => candidates.deleteNote(ctx, noteId))).rejects.toMatchObject({
      code: 'note_not_found',
    });
  });
});

describe('Scenario: Empty, too long and error states', () => {
  it('a 2,001-character or blank note is refused, naming the limit and never the text, and nothing is saved', async () => {
    const before = (await admin.execute(sql`select 1 from candidates.note`)).length;
    for (const body of ['x'.repeat(2001), '   '])
      await expect(add(AYESHA, sae, body)).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CandidateError && error.code === 'note_body' && !error.message.includes('xxx'),
      );
    expect((await admin.execute(sql`select 1 from candidates.note`)).length).toBe(before);
  });

  it('the database refuses a body over 2,000 characters or a deleted note keeping its text', async () => {
    const insert = (body: string | null, deletedAt: Date | null) =>
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`insert into candidates.note (id, workspace_id, candidate_id, job_id, author_user_id, body, created_at, deleted_at)
          values (${id(Math.floor(Math.random() * 1e9))}, ${w1}, ${sara}, ${sae}, ${AYESHA}, ${body}, ${NOW.toISOString()}, ${deletedAt?.toISOString() ?? null})`),
      );
    await expect(insert('x'.repeat(2001), null)).rejects.toThrow(expect.objectContaining({ code: '23514' }));
    await expect(insert('kept', NOW)).rejects.toThrow(expect.objectContaining({ code: '23514' }));
  });
});

describe('Scenario: Row-level security holds without the repository filter', () => {
  // SAFETY: mutation check: ALTER TABLE candidates.note DISABLE ROW LEVEL SECURITY before the read -> this test failed
  it("a Gulf Talent Partners transaction reading Sara's note by id, with no workspace filter, gets no row", async () => {
    const { noteId } = await add(AYESHA, sae, 'RLS check.');
    const rows = await withWorkspace(app, w2, (tx) =>
      tx.execute(sql`select id from candidates.note where id = ${noteId}`),
    );
    expect(rows).toHaveLength(0);
    const own = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select id from candidates.note where id = ${noteId}`),
    );
    expect(own).toHaveLength(1);
  });
});

describe('Notes follow a merge and its undo (AIV-P1-018)', () => {
  // SAFETY: mutation check: dropped `moveNotes` from merge -> this test failed (the note stayed on the merged person)
  it("a duplicate's note moves to the person they are merged into, and back when the merge is undone", async () => {
    const data = await as(AYESHA, w1, (ctx) =>
      jobs.createJob(ctx, {
        title: 'Data Engineer',
        jobType: 'ai_llm_engineering',
        hiringOwnerUserId: null,
        description: 'Data Engineer, synthetic demo job.',
        synthetic: true,
      }),
    ).then((j) => j.id);
    const { personId: duplicate } = await as(AYESHA, w1, (ctx) =>
      intake.receiveApplication(ctx, {
        jobId: data,
        person: {
          displayName: 'Sara Al Qahtani',
          identifiers: [{ type: 'cv_hash', value: 'd'.repeat(64) }],
          synthetic: true,
        },
        source: 'linkedin',
      }),
    );
    expect(duplicate).not.toBe(sara);
    const { noteId } = await as(AYESHA, w1, (ctx) =>
      candidates.addNote(ctx, { candidateId: duplicate, jobId: data, body: 'Merge check.' }),
    );
    const { mergeId } = await as(AYESHA, w1, (ctx) =>
      candidates.mergePeople(ctx, sara, duplicate, 'Same person, second CV'),
    );
    expect((await as(AYESHA, w1, (ctx) => candidates.listNotes(ctx, sara, data))).map((n) => n.id)).toEqual([noteId]);

    await as(AYESHA, w1, (ctx) => candidates.unmergePeople(ctx, mergeId, 'Not the same person'));
    expect((await as(AYESHA, w1, (ctx) => candidates.listNotes(ctx, duplicate, data))).map((n) => n.id)).toEqual([
      noteId,
    ]);
  });
});
