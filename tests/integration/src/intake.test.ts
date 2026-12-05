import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import {
  IntakeError,
  SOURCES,
  type IntakeContract,
  type ReceiveApplicationInput,
  type Source,
} from '@credalent/intake';
import { createIntake } from '@credalent/intake/composition';
import { createJobs } from '@credalent/jobs/composition';
import type { JobsContract } from '@credalent/jobs';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-017 acceptance scenarios against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005).
// Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const LINA = '0190d4a2-0000-7000-8000-0000000011aa';
const HUDA = '0190d4a2-0000-7000-8000-00000000d0da';
const NOW = new Date('2026-11-20T09:00:00.000Z');
const cvHash = (n: number) => n.toString(16).padStart(64, '0');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const newJob = (workspaceId: string, title: string) =>
  as(
    ALEX,
    workspaceId,
    async (ctx) =>
      (
        await jobs.createJob(ctx, {
          title,
          jobType: 'ai_llm_engineering',
          description: `${title}, synthetic.`,
          synthetic: true,
        })
      ).id,
  );

const arrival = (jobId: string, name: string, n: number, source: Source, email?: string): ReceiveApplicationInput => ({
  jobId,
  person: {
    displayName: name,
    identifiers: [{ type: 'cv_hash', value: cvHash(n) }, ...(email ? [{ type: 'email' as const, value: email }] : [])],
    synthetic: true,
  },
  source,
  fileIds: [crypto.randomUUID()],
  links: ['https://portfolio.credalent.example/candidate'],
});

const count = async (table: string) =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(table)}`))[0]?.n);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  intake = createIntake(
    workspaces,
    createCandidates(workspaces, () => NOW),
    jobs,
    displayNamesInWorkspace,
    audit,
    () => NOW,
  );
  const newWorkspace = async (name: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
      .id;
  w1 = await newWorkspace('Demo Hiring Co');
  w2 = await newWorkspace('Gulf Talent Partners');
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LINA}, 'interviewer', 'active'),
        (${w1}, ${HUDA}, 'hiring_owner', 'active')`,
    ),
  );
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Migrations', () => {
  it('intake tables are owned by aivera_migrator with row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tablename as name, t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'intake' order by name`);
    expect([...tables]).toEqual([
      { name: 'application', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'application_source', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'import_batches', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'inbox', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'outbox', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'sheet_imports', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'upload_links', owner: 'aivera_migrator', rls: true, forced: true },
    ]);
  });
});

describe('Scenario Outline: Each source is recorded', () => {
  it.each(SOURCES.map((source, i) => [source, i] as const))(
    'an application arriving from %s has that source',
    async (source, i) => {
      const jobId = await newJob(w1, 'QA Automation Engineer');
      const result = await as(ALEX, w1, (ctx) =>
        intake.receiveApplication(ctx, arrival(jobId, 'Paolo Garcia', 100 + i, source)),
      );
      expect(result.created).toBe(true);
      const rows = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ source: string; stage: string }>(sql`select s.source, a.stage from intake.application_source s
        join intake.application a on a.id = s.application_id where a.id = ${result.applicationId}`),
      );
      expect([...rows]).toEqual([{ source, stage: 'new' }]);
    },
  );
});

describe('Scenario: A second arrival adds a source, not an application', () => {
  // SAFETY: mutation check: dropped application_person_job_key in intake 0000 -> this test failed (two applications)
  it('Sneha Iyer via LinkedIn, then the same CV by Email for the same job: one application, two sources', async () => {
    const jobId = await newJob(w1, 'Senior AI Engineer');
    const first = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(jobId, 'Sneha Iyer', 1, 'linkedin')),
    );
    const second = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(jobId, 'Sneha Iyer', 1, 'email', 'sneha.iyer@example.com')),
    );
    expect(second).toMatchObject({ applicationId: first.applicationId, personId: first.personId, created: false });
    const sources = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ source: string }>(
        sql`select source from intake.application_source where application_id = ${first.applicationId} order by source desc`,
      ),
    );
    expect(sources.map((r) => r.source)).toEqual(['linkedin', 'email']);
  });
});

describe('Scenario: One person, several jobs', () => {
  it('Youssef Aziz applies to 5 jobs with the same CV: one person and 5 applications', async () => {
    const results = [];
    for (let i = 0; i < 5; i++) {
      const jobId = await newJob(w1, `Job ${i + 1}`);
      results.push(
        await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(jobId, 'Youssef Aziz', 2, 'careers_page'))),
      );
    }
    expect(new Set(results.map((r) => r.personId)).size).toBe(1);
    expect(new Set(results.map((r) => r.applicationId)).size).toBe(5);
  });
});

describe('Scenario: Intake triggers ingestion through the outbox', () => {
  // SAFETY: mutation check: removed publishApplicationReceived from receiveApplication -> this test failed (no event)
  it('receiving an application writes ApplicationReceived.v1 with opaque ids only', async () => {
    const jobId = await newJob(w1, 'Data Engineer');
    const result = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(jobId, 'Anna Schmidt', 3, 'referral')),
    );
    const events = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ type: string; payload: unknown }>(
        sql`select type, payload from intake.outbox where payload->>'sourceId' = ${result.sourceId}`,
      ),
    );
    expect([...events]).toEqual([
      { type: 'ApplicationReceived.v1', payload: { applicationId: result.applicationId, sourceId: result.sourceId } },
    ]);
  });

  it('a rolled-back arrival writes neither the application nor the event', async () => {
    const jobId = await newJob(w1, 'Platform Engineer');
    const before = [
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
    ];
    await expect(
      as(ALEX, w1, async (ctx) => {
        await intake.receiveApplication(ctx, arrival(jobId, 'Mark Reyes', 4, 'whatsapp'));
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect([
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
    ]).toEqual(before);
  });
});

describe('Scenario: Applications to an unknown or other-workspace job are refused', () => {
  // SAFETY: mutation check: removed the jobExists check (now jobResource) from receiveApplication -> this test failed (no IntakeError, rows written)
  it('a job from W2 named inside W1 fails with "Job not found" and nothing is written', async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    const before = [
      await count('candidates.person'),
      await count('candidates.outbox'),
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
    ];
    const refused = as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(w2Job, 'Fatima Al Hammadi', 5, 'email')),
    );
    await expect(refused).rejects.toThrow(IntakeError);
    await expect(refused).rejects.toThrow('Job not found');
    await expect(
      as(ALEX, w1, (ctx) =>
        intake.receiveApplication(ctx, arrival(crypto.randomUUID(), 'Fatima Al Hammadi', 5, 'email')),
      ),
    ).rejects.toThrow('Job not found');
    expect([
      await count('candidates.person'),
      await count('candidates.outbox'),
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
    ]).toEqual(before);
  });
});

describe('Scenario: There is no automatic rejection stage', () => {
  it('the database refuses a stage meaning rejected', async () => {
    const jobId = await newJob(w1, 'Backend Engineer');
    const { applicationId } = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(jobId, 'Paolo Garcia', 6, 'linkedin')),
    );
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`update intake.application set stage = 'rejected' where id = ${applicationId}`),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'application_stage_check' });
  });
});

describe('Applications are isolated by workspace (ADR-005)', () => {
  // SAFETY: mutation check: ALTER POLICY application_tenant_isolation and application_source_tenant_isolation USING (true) WITH CHECK (true) -> this test and the next failed (saw both workspaces' rows)
  it('W1 sees only its own applications and sources even with no WHERE clause', async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    await as(ALEX, w2, (ctx) => intake.receiveApplication(ctx, arrival(w2Job, 'Sneha Iyer', 1, 'linkedin')));
    const rows = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ workspace_id: string }>(
        sql`select workspace_id from intake.application union all select workspace_id from intake.application_source`,
      ),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.workspace_id))).toEqual(new Set([w1]));
  });

  it('with no app.workspace_id set nothing is visible', async () => {
    expect([...(await app.execute(sql`select * from intake.application`))]).toEqual([]);
  });

  // SAFETY: mutation check: made the foreign key application_id -> application(id) only -> this test failed (the insert succeeded)
  it("a source cannot point at another workspace's application", async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    const { applicationId } = await as(ALEX, w2, (ctx) =>
      intake.receiveApplication(ctx, arrival(w2Job, 'Anna Schmidt', 3, 'email')),
    );
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`insert into intake.application_source (id, workspace_id, application_id, source, received_at, file_ids, links)
          values (${crypto.randomUUID()}, ${w1}, ${applicationId}, 'email', now(), '{}', '{}')`),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('Authorisation (ADR-005 point 6)', () => {
  // SAFETY: mutation check: removed authorize(ctx, 'candidate.create') from receiveApplication -> this test failed (no ForbiddenError)
  it('an interviewer cannot record an application', async () => {
    const jobId = await newJob(w1, 'Interview job');
    await expect(
      as(LINA, w1, (ctx) => intake.receiveApplication(ctx, arrival(jobId, 'Mark Reyes', 7, 'email'))),
    ).rejects.toThrow(ForbiddenError);
  });
});

describe('AIV-P1-086: listApplicationsForJob', () => {
  it('Scenario: Applicants appear right after adding them: one row each, with name, stage, received date and first source', async () => {
    const jobId = await newJob(w1, 'Senior Backend Engineer');
    const cast: [string, Source][] = [
      ['Sara Al Qahtani', 'linkedin'],
      ['Arjun Menon', 'referral'],
      ['Huda Al Mansoori', 'email'],
    ];
    const expected = [];
    for (const [i, [name, source]] of cast.entries()) {
      const { applicationId, personId } = await as(ALEX, w1, (ctx) =>
        intake.receiveApplication(ctx, arrival(jobId, name, 200 + i, source)),
      );
      expected.unshift({ applicationId, personId, displayName: name, stage: 'new', receivedAt: NOW, source });
    }
    // A second arrival of Sara's CV adds a source, not a row, and her row keeps the first source.
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(jobId, 'Sara Al Qahtani', 200, 'whatsapp')));
    // Newest first.
    expect(await as(ALEX, w1, (ctx) => intake.listApplicationsForJob(ctx, jobId))).toEqual(expected);
  });

  it('a job with no applicants lists none', async () => {
    const jobId = await newJob(w1, 'Empty job');
    expect(await as(ALEX, w1, (ctx) => intake.listApplicationsForJob(ctx, jobId))).toEqual([]);
  });

  // SAFETY: mutation check: job-scope check removed -> this test failed (jobResource lookup and authorize dropped from listApplicationsForJob: Huda read Senior Backend Engineer's applicant, name included)
  it('Scenario: A hiring owner not granted this job is refused: Huda, granted only "Data Analyst"', async () => {
    const analyst = await newJob(w1, 'Data Analyst');
    const backend = await newJob(w1, 'Senior Backend Engineer');
    await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: HUDA, jobId: analyst }));
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(analyst, 'Arjun Menon', 210, 'email')));
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(backend, 'Huda Al Mansoori', 211, 'email')));
    const refused = as(HUDA, w1, (ctx) => intake.listApplicationsForJob(ctx, backend));
    await expect(refused).rejects.toThrow(IntakeError);
    await expect(refused).rejects.toThrow('Job not found');
    const own = await as(HUDA, w1, (ctx) => intake.listApplicationsForJob(ctx, analyst));
    expect(own.map((r) => r.displayName)).toEqual(['Arjun Menon']);
  });

  // SAFETY: mutation check: ALTER POLICY application_tenant_isolation ON intake.application USING (true) WITH CHECK (true) -> this test failed (W1 read W2's application); the job-scope mutation above also failed it (no "Job not found")
  it("Scenario: Another workspace cannot read the list, with the repository's workspace filter removed as well", async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    await as(ALEX, w2, (ctx) => intake.receiveApplication(ctx, arrival(w2Job, 'Sara Al Qahtani', 220, 'linkedin')));
    await expect(as(ALEX, w1, (ctx) => intake.listApplicationsForJob(ctx, w2Job))).rejects.toThrow('Job not found');
    const seen = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select id from intake.application where job_id = ${w2Job}`),
    );
    expect([...seen]).toEqual([]);
    const [all] = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from intake.application where job_id = ${w2Job}`,
    );
    expect(all?.n).toBe(1); // the row exists, so the empty read above is row-level security
  });
});

describe('AIV-P1-021: listNewApplications', () => {
  it('Scenario: A row shows every source: each new application once, with every arrival and its submission', async () => {
    const qa = await newJob(w1, 'QA Automation Engineer');
    const { applicationId: fatima, personId } = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(qa, 'Fatima Al Hammadi', 500, 'linkedin')),
    );
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(qa, 'Fatima Al Hammadi', 500, 'referral')));
    const { applicationId: anna } = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(qa, 'Anna Schmidt', 501, 'referral')),
    );
    const { applicationId: chosen } = await as(ALEX, w1, (ctx) =>
      intake.receiveApplication(ctx, arrival(qa, 'Mark Reyes', 502, 'whatsapp')),
    );
    await admin.execute(
      sql`update intake.application set submitted_to_client_at = ${NOW.toISOString()} where id = ${anna}`,
    );
    // Chosen for interview: assessed, so no longer the Inbox's.
    await admin.execute(sql`update intake.application set stage = 'interview' where id = ${chosen}`);
    const listed = await as(ALEX, w1, (ctx) => intake.listNewApplications(ctx, qa));
    expect(listed.toSorted((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? ''))).toEqual([
      expect.objectContaining({ applicationId: anna, displayName: 'Anna Schmidt', submittedToClientAt: NOW }),
      {
        applicationId: fatima,
        personId,
        displayName: 'Fatima Al Hammadi',
        submittedToClientAt: null,
        // AIV-P1-022: each arrival keeps the CV hash it came with, for the Inbox's "same CV" line.
        arrivals: [
          { source: 'linkedin', receivedAt: NOW, cvHash: cvHash(500) },
          { source: 'referral', receivedAt: NOW, cvHash: cvHash(500) },
        ],
      },
    ]);
  });

  // SAFETY: mutation check: jobResource lookup and authorize dropped from listNewApplications -> this test failed (Huda read the ungranted job)
  it('a hiring owner not granted the job is refused', async () => {
    const backend = await newJob(w1, 'Senior Backend Engineer');
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(backend, 'Paolo Garcia', 510, 'email')));
    await expect(as(HUDA, w1, (ctx) => intake.listNewApplications(ctx, backend))).rejects.toThrow('Job not found');
  });

  // SAFETY: mutation check: ALTER POLICY application_tenant_isolation and application_source_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (W1's unfiltered read saw W2's application)
  it("Scenario: Another workspace's applicants never show, with the repository's workspace filter removed as well", async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    await as(ALEX, w2, (ctx) => intake.receiveApplication(ctx, arrival(w2Job, 'Youssef Aziz', 520, 'linkedin')));
    await expect(as(ALEX, w1, (ctx) => intake.listNewApplications(ctx, w2Job))).rejects.toThrow('Job not found');
    const seen = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select a.id from intake.application a join intake.application_source s on s.application_id = a.id
        where a.job_id = ${w2Job} and a.stage in ('new', 'first_pass_done')`),
    );
    expect([...seen]).toEqual([]);
    expect((await as(ALEX, w2, (ctx) => intake.listNewApplications(ctx, w2Job))).map((a) => a.displayName)).toEqual([
      'Youssef Aziz',
    ]);
  });
});

describe('AIV-P1-101: countApplications', () => {
  it('Scenario: The page for Senior AI Engineer: every source counts, once per application', async () => {
    const sae = await newJob(w1, 'Senior AI Engineer');
    const other = await newJob(w1, 'Staff Backend Engineer');
    const empty = await newJob(w1, 'Empty job');
    await as(ALEX, w1, async (ctx) => {
      // Sara's CV twice through the careers page and once by email: one application, counted once.
      await intake.receiveApplication(ctx, arrival(sae, 'Sara Al Qahtani', 300, 'careers_page'));
      await intake.receiveApplication(ctx, arrival(sae, 'Sara Al Qahtani', 300, 'careers_page'));
      await intake.receiveApplication(ctx, arrival(sae, 'Sara Al Qahtani', 300, 'email'));
      // First by LinkedIn, then through the careers page: still one application.
      await intake.receiveApplication(ctx, arrival(sae, 'Arjun Menon', 301, 'linkedin'));
      await intake.receiveApplication(ctx, arrival(sae, 'Arjun Menon', 301, 'careers_page'));
      await intake.receiveApplication(ctx, arrival(sae, 'Huda Al Mansoori', 302, 'referral'));
      // Another job's applications are not this job's.
      await intake.receiveApplication(ctx, arrival(other, 'Daniel Novak', 303, 'careers_page'));
    });
    expect(await as(ALEX, w1, (ctx) => intake.countApplications(ctx, sae))).toEqual(3);
    expect(await as(ALEX, w1, (ctx) => intake.countApplications(ctx, other))).toEqual(1);
    expect(await as(ALEX, w1, (ctx) => intake.countApplications(ctx, empty))).toEqual(0);
  });

  // SAFETY: mutation check: jobResource lookup and authorize dropped from countApplications -> this test failed (Huda counted the ungranted job)
  it('a hiring owner not granted the job is refused, and counts the job she is granted', async () => {
    const analyst = await newJob(w1, 'Data Analyst');
    const backend = await newJob(w1, 'Senior Backend Engineer');
    await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: HUDA, jobId: analyst }));
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(analyst, 'Arjun Menon', 310, 'careers_page')));
    await as(ALEX, w1, (ctx) => intake.receiveApplication(ctx, arrival(backend, 'Huda Al Mansoori', 311, 'email')));
    await expect(as(HUDA, w1, (ctx) => intake.countApplications(ctx, backend))).rejects.toThrow('Job not found');
    expect(await as(HUDA, w1, (ctx) => intake.countApplications(ctx, analyst))).toEqual(1);
  });

  // SAFETY: mutation check: ALTER POLICY application_tenant_isolation and application_source_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (the unfiltered count in W1 saw W2's application); the job-scope mutation above failed it too (no "Job not found")
  it("Scenario: Another workspace's job: refused, and row-level security hides its applications from the count", async () => {
    const w2Job = await newJob(w2, 'Gulf job');
    await as(ALEX, w2, (ctx) => intake.receiveApplication(ctx, arrival(w2Job, 'Sara Al Qahtani', 320, 'careers_page')));
    await expect(as(ALEX, w1, (ctx) => intake.countApplications(ctx, w2Job))).rejects.toThrow('Job not found');
    // The count's query with the repository's workspace filter removed, inside W1: row-level security alone hides it.
    const [seen] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ n: number }>(sql`select count(distinct a.id)::int as n from intake.application a
        join intake.application_source s on s.application_id = a.id where a.job_id = ${w2Job}`),
    );
    expect(seen?.n).toBe(0);
    expect(await as(ALEX, w2, (ctx) => intake.countApplications(ctx, w2Job))).toEqual(1);
  });
});

// AIV-P1-104: one confirmation per batch. Synthetic cast only.
const cvArrival = (n: number, name: string): Omit<ReceiveApplicationInput, 'jobId'> => {
  const { jobId: _, ...rest } = arrival('', name, n, 'linkedin');
  return rest;
};
const batchOf = (jobId: string, people: [number, string][], wordingKey = 'import.rightToProcess.v1') => ({
  jobId,
  rightToProcessConfirmed: true as const,
  wordingKey,
  arrivals: people.map(([n, name]) => cvArrival(n, name)),
});
const CAST: [number, string][] = [
  [400, 'Fatima Al Hammadi'],
  [401, 'Sneha Iyer'],
  [402, 'Paolo Garcia'],
];
const tables = ['intake.import_batches', 'intake.application', 'intake.application_source', 'intake.outbox'];
const auditEntries = async (action: string) => [
  ...(await admin.execute<{
    actor_id: string;
    subject_id: string;
    occurred_at: string;
    after: Record<string, unknown>;
  }>(
    sql`select actor_id, subject_id, occurred_at, after from audit.entry where action = ${action} order by occurred_at, id`,
  )),
];

describe('AIV-P1-104: confirm once per imported batch', () => {
  it('Scenario: A confirmed batch is recorded: one batch row, every source carries it, one audit entry', async () => {
    const jobId = await newJob(w1, 'Senior AI Engineer');
    const before = (await auditEntries('intake.batch_confirmed')).length;
    const { batchId, applications } = await as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, batchOf(jobId, CAST)));
    expect(applications).toHaveLength(3);
    const [row] = await admin.execute(sql`select * from intake.import_batches where id = ${batchId}`);
    expect(row).toMatchObject({
      workspace_id: w1,
      job_id: jobId,
      confirmed_by: ALEX,
      confirmed_at: '2026-11-20 09:00:00+00',
      wording_key: 'import.rightToProcess.v1',
      wording_version: 'v1',
      cvs: 3,
    });
    const [sources] = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from intake.application_source where batch_id = ${batchId}`,
    );
    expect(sources?.n).toBe(3);
    const entries = await auditEntries('intake.batch_confirmed');
    expect(entries).toHaveLength(before + 1);
    expect(entries.at(-1)).toEqual({
      actor_id: ALEX,
      subject_id: batchId,
      occurred_at: '2026-11-20 09:00:00+00',
      after: { jobId, wordingVersion: 'v1', cvs: 3, people: 3 },
    });
  });

  // SAFETY: mutation check: removed the rightToProcessConfirmed check from receiveBatch -> this test failed (a batch and three applications were written)
  it('Scenario: The server refuses a batch without the confirmation: nothing is added, queued or audited', async () => {
    const jobId = await newJob(w1, 'Staff Backend Engineer');
    const before = [...(await Promise.all(tables.map(count))), (await auditEntries('intake.batch_confirmed')).length];
    for (const confirmed of [false, undefined]) {
      await expect(
        as(ALEX, w1, (ctx) =>
          intake.receiveBatch(ctx, { ...batchOf(jobId, CAST), rightToProcessConfirmed: confirmed as never }),
        ),
      ).rejects.toMatchObject({ code: 'confirmation_required' });
    }
    expect([...(await Promise.all(tables.map(count))), (await auditEntries('intake.batch_confirmed')).length]).toEqual(
      before,
    );
  });

  it('Scenario: Each save is its own batch, and a new wording is a new version', async () => {
    const jobId = await newJob(w1, 'Data Analyst');
    const first = await as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, batchOf(jobId, CAST)));
    const second = await as(ALEX, w1, (ctx) =>
      intake.receiveBatch(ctx, batchOf(jobId, [[403, 'Anna Schmidt']], 'import.rightToProcess.v2')),
    );
    expect(second.batchId).not.toBe(first.batchId);
    const rows = await admin.execute(
      sql`select id, wording_version, cvs from intake.import_batches where job_id = ${jobId} order by wording_version`,
    );
    expect([...rows]).toEqual([
      { id: first.batchId, wording_version: 'v1', cvs: 3 },
      { id: second.batchId, wording_version: 'v2', cvs: 1 },
    ]);
    await expect(
      as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, batchOf(jobId, CAST, 'import.title'))),
    ).rejects.toMatchObject({ code: 'invalid_wording' });
  });

  it.each([
    ['the job’s hiring owner', HUDA],
    ['an interviewer granted the job', LINA],
  ])('Scenario Outline: Only recruiters and admins add people: %s is refused, no batch recorded', async (_, user) => {
    const jobId = await newJob(w1, 'Product Analyst');
    await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: user, jobId }));
    const before = await count('intake.import_batches');
    await expect(as(user, w1, (ctx) => intake.receiveBatch(ctx, batchOf(jobId, CAST)))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(await count('intake.import_batches')).toBe(before);
  });

  it("Scenario Outline: another workspace's job is not found, no batch recorded", async () => {
    const theirs = await newJob(w2, 'Gulf Recruiter job');
    const before = [await count('intake.import_batches'), await count('intake.application')];
    await expect(as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, batchOf(theirs, CAST)))).rejects.toBeInstanceOf(
      IntakeError,
    );
    expect([await count('intake.import_batches'), await count('intake.application')]).toEqual(before);
  });

  it('a link added later to an application inherits its batch', async () => {
    const jobId = await newJob(w1, 'ML Engineer');
    const { batchId, applications } = await as(ALEX, w1, (ctx) =>
      intake.receiveBatch(ctx, batchOf(jobId, [[410, 'Sara Al Qahtani']])),
    );
    const { sourceId } = await as(ALEX, w1, (ctx) =>
      intake.addLink(ctx, applications[0]?.applicationId ?? '', 'https://portfolio.credalent.example/sara'),
    );
    const [row] = await admin.execute(sql`select batch_id from intake.application_source where id = ${sourceId}`);
    expect(row).toEqual({ batch_id: batchId });
  });

  // SAFETY: mutation check: ALTER POLICY import_batches_tenant_isolation ON intake.import_batches USING (true) WITH CHECK (true) -> this test failed (the unfiltered read in W1 saw W2's batch)
  it("row-level security hides another workspace's batch from a read with no workspace filter", async () => {
    const theirs = await newJob(w2, 'Gulf Analyst job');
    const { batchId } = await as(ALEX, w2, (ctx) =>
      intake.receiveBatch(ctx, batchOf(theirs, [[420, 'Omar Al Suwaidi']])),
    );
    const seen = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select id from intake.import_batches where id = ${batchId}`),
    );
    expect([...seen]).toEqual([]);
    const all = await admin.execute(sql`select id from intake.import_batches where id = ${batchId}`);
    expect([...all]).toHaveLength(1);
  });
});
