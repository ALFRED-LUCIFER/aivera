import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { QualitySignals } from '@credalent/assessment';
import { createQualitySignals } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Feature: AI quality signals for operators, in aggregate (AIV-P1-127), against real PostgreSQL as the non-owner
// aivera_app role: each workspace's counts read inside its own withWorkspace, as server/operator.ts reads them.
// Synthetic workspaces only (personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const id = (n: number) => `0190d4a2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const NOW = new Date('2026-12-01T09:00:00.000Z');
const SINCE = new Date('2026-11-01T09:00:00.000Z');
const QUESTIONS = 'assessment.suggestQuestions@1';

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let signals: QualitySignals;
let gulf: string;
let sample: string;
let next = 0x100;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

/** A stored snapshot, as the assessment worker writes one: the prior snapshot an outcome names. */
const snapshot = async (workspaceId: string) => {
  const resultId = id(next++);
  await withWorkspace(app, workspaceId, (tx) =>
    tx.execute(sql`insert into assessment.result (id, workspace_id, candidate_id, job_id, rubric_version_id, backed_score,
        upper_bound, meets_need, competency_count, missing_critical, confidence, competencies, assessed_at)
      values (${resultId}, ${workspaceId}, ${id(next++)}, ${id(next++)}, ${id(next++)}, 55, 78, 1, 2, '[]'::jsonb, 'Medium',
        '[]'::jsonb, ${NOW.toISOString()})`),
  );
  return resultId;
};

/** `count` verdicts in the workspace, each from a different member, as recordAiFeedback stores them. */
const verdicts = (
  workspaceId: string,
  count: number,
  verdict: string,
  reasonCode: string | null,
  at = NOW,
  templateVersion: string | null = QUESTIONS,
) =>
  withWorkspace(app, workspaceId, async (tx) => {
    for (let i = 0; i < count; i++)
      await tx.execute(sql`insert into assessment.ai_feedback (id, workspace_id, job_id, subject_kind, subject_id,
          template_version, deployment, verdict, reason_code, actor_id, created_at, updated_at)
        values (${id(next++)}, ${workspaceId}, ${id(1)}, 'suggested_question', ${`${id(2)}:${id(3)}:${i}`},
          ${templateVersion}, ${templateVersion && 'gpt-main'}, ${verdict}, ${reasonCode}, ${id(next++)},
          ${at.toISOString()}, ${at.toISOString()})`);
  });

const outcome = async (workspaceId: string, value: string | null, rating = 'clearly_shown') => {
  const prior = await snapshot(workspaceId);
  await withWorkspace(app, workspaceId, (tx) =>
    tx.execute(sql`insert into assessment.interview_outcome (workspace_id, job_id, scorecard_id, prior_snapshot_id,
        competency_id, rating, prior_strength, outcome, created_at)
      values (${workspaceId}, ${id(1)}, ${id(next++)}, ${prior}, ${id(next++)}, ${rating}, 'strong', ${value},
        ${NOW.toISOString()})`),
  );
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  workspaces = createWorkspaces(
    app,
    createAudit(app, () => NOW),
  );
  signals = createQualitySignals(app);
  const workspace = (name: string, creatorUserId: string) =>
    workspaces
      .createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })
      .then((w) => w.id);
  gulf = await workspace('Gulf Talent Partners', id(0xa1));
  sample = await workspace('Sample Logistics LLC', id(0xa2));
  // Scenario: Rates per prompt version: 50 rated suggested questions, 36 helpful, 9 not helpful and 5 corrected.
  await verdicts(gulf, 36, 'helpful', null);
  await verdicts(gulf, 9, 'not_helpful', 'not_relevant_to_job');
  await verdicts(gulf, 3, 'corrected', 'wrong_evidence_cited');
  await verdicts(gulf, 2, 'corrected', 'claim_treated_as_evidence');
  // Older than the window: not counted.
  await verdicts(gulf, 4, 'helpful', null, new Date('2026-10-01T09:00:00.000Z'));
  await outcome(gulf, 'confirmed');
  await outcome(gulf, 'contradicted', 'not_shown');
  await outcome(gulf, null, 'partly_shown');
  // Scenario: Small numbers are hidden: Sample Logistics LLC has 3 signals this month.
  await verdicts(sample, 3, 'helpful', null, NOW, null);
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Rates per prompt version, counted per workspace', () => {
  it("reads one workspace's verdicts by version, deployment, verdict and reason, and its counted outcomes", async () => {
    const counts = await signals.countsFor(gulf, SINCE);
    const of = (verdict: string, reasonCode: string | null) =>
      counts.feedback.find((r) => r.verdict === verdict && r.reasonCode === reasonCode)?.count;
    expect([
      of('helpful', null),
      of('not_helpful', 'not_relevant_to_job'),
      of('corrected', 'wrong_evidence_cited'),
      of('corrected', 'claim_treated_as_evidence'),
    ]).toEqual([36, 9, 3, 2]);
    expect(counts.feedback.every((r) => r.templateVersion === QUESTIONS && r.deployment === 'gpt-main')).toBe(true);
    // A rating that counts as none (Partly shown) is left out.
    expect(counts.outcomes.toSorted((a, b) => a.outcome.localeCompare(b.outcome))).toEqual([
      { outcome: 'confirmed', count: 1 },
      { outcome: 'contradicted', count: 1 },
    ]);
  });

  it('Scenario: Aggregates only: the read returns codes and counts, never a subject, member or candidate id', async () => {
    const counts = await signals.countsFor(gulf, SINCE);
    expect(JSON.stringify(counts)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("Sample Logistics LLC's read holds its own 3 signals only", async () => {
    expect(await signals.countsFor(sample, SINCE)).toEqual({
      feedback: [{ templateVersion: null, deployment: null, verdict: 'helpful', reasonCode: null, count: 3 }],
      outcomes: [],
    });
  });
});

describe('Scenario: Row-level security holds without the repository filter', () => {
  // SAFETY: mutation check: ALTER TABLE assessment.interview_outcome DISABLE ROW LEVEL SECURITY before the read -> this
  // test failed. Removing FORCE alone fails the forced-RLS listing in assessment.test.ts (aivera_app owns no table).
  it("a Sample Logistics LLC transaction reading interview outcomes with no workspace filter sees none of Gulf's", async () => {
    const leaked = await withWorkspace(app, sample, (tx) =>
      tx.execute(sql`select scorecard_id from assessment.interview_outcome`),
    );
    expect(leaked).toHaveLength(0);
    const own = await withWorkspace(app, gulf, (tx) =>
      tx.execute(sql`select scorecard_id from assessment.interview_outcome`),
    );
    expect(own).toHaveLength(3);
  });
});
