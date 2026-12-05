import type { RankingRow, StoredAssessment } from '@credalent/assessment';
import type { EvidenceItemView } from '@credalent/evidence';
import { ForbiddenError, type Role } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { firstPage, withNextPage } from '@/features/mcp-widgets/domain/ranking.ts';
import { getCandidateEvidenceOutput, getRankingOutput } from '../domain/assessment.ts';
import { getJobProgressOutput } from '../domain/progress.ts';
import { getCandidateEvidence, getJobProgress, getRanking } from './assessment.ts';

// AIV-P1-233 and AIV-P1-234: get_ranking and get_candidate_evidence through the real `mcpTool` guard, with the module
// contracts stood in. The guard's own audit-last rule is apps/web/src/server/mcp.test.ts; the module chain on
// PostgreSQL is tests/integration/src/mcp-read-tools.test.ts (job scoping, the policy, the audit entry) and
// candidate-profile.test.ts (the stored application, the ranking list it pages through). Synthetic cast only
// (personas.md), emails @example.com.
const AYESHA = '0190d4a2-0000-7000-8000-00000000b233';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c233';
const SENIOR_AI = '0190d4a2-0000-7000-9000-000000002331';
const PLATFORM = '0190d4a2-0000-7000-9000-000000002332';
const SARA = '0190d4a2-0000-7000-8000-00000000d001';
const RUBRIC = '0190d4a2-0000-7000-8000-00000000a001';
const EVAL = '0190d4a2-0000-7000-8000-00000000a011';
const LLM = '0190d4a2-0000-7000-8000-00000000a012';
const ORIGIN = 'https://app.credalent.example';
const caller = { userId: AYESHA, grantId: 'grant-ayesha', workspaceChosen: true, client: 'Claude' as const };
const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'admin' as Role, tx: {} };
const person = (n: number) => `0190d4a2-0000-7000-8000-${String(n).padStart(12, '0')}`;

const h = vi.hoisted(() => ({
  authorize: vi.fn(),
  record: vi.fn(),
  jobs: { getJob: vi.fn() },
  intake: { listApplicationsForJob: vi.fn() },
  assessment: { listRanking: vi.fn(), getLatestAssessment: vi.fn(), countAssessed: vi.fn() },
  evidence: { listEvidenceForCandidate: vi.fn(), listCvStatuses: vi.fn(), countPendingReads: vi.fn() },
  approvedRubric: vi.fn(),
}));
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => ({
    activeWorkspace: async () => MERIDIAN,
    listMyWorkspaces: async () => [{ id: MERIDIAN, name: 'Meridian Talent', status: 'active' }],
    withWorkspace: (_session: unknown, _id: string, fn: (c: object) => unknown) => fn(ctx),
    authorize: h.authorize,
    getSettings: async () => ({ connectorEnabled: true }),
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => h.jobs,
  getApprovedRubricReads: () => ({ approvedRubric: h.approvedRubric }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => h.intake }));
vi.mock('@/server/assessment', () => ({ getAssessment: () => h.assessment }));
vi.mock('@/server/evidence', () => ({ getEvidence: () => h.evidence }));
vi.mock('@/server/operator', () => ({ getAudit: () => ({ record: h.record }) }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: ORIGIN }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const REFUSED = {
  content: [{ type: 'text', text: 'You do not have access to this. Ask your workspace admin.' }],
  isError: true,
};
const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;
const at = new Date('2026-11-20T09:00:00Z');

/** A cited item of `candidateId`, with fields that must never leave: the excerpt, the source's address and file. */
const item = (
  id: string,
  candidateId: string,
  competencyId: string,
  over: Partial<Pick<EvidenceItemView, 'provenance' | 'strength'>> & {
    kind?: 'cv' | 'repository';
    label?: string;
  } = {},
): EvidenceItemView => ({
  id,
  workspaceId: MERIDIAN,
  sourceId: `src-${id}`,
  candidateId,
  excerpt: 'Planted CV sentence: call me on +971 50 000 0000 or sara@example.com',
  excerptSpan: 'page 1',
  provenance: over.provenance ?? 'submitted',
  strength: over.strength ?? 'strong',
  limit: 'Authorship unverified.',
  synthetic: true,
  createdAt: at,
  source: {
    id: `src-${id}`,
    workspaceId: MERIDIAN,
    candidateId,
    kind: over.kind ?? 'repository',
    label: over.label ?? 'llm-eval-harness',
    url: 'https://github.com/sara-example/llm-eval-harness',
    blobFileId: 'file-1',
    capturedAt: at,
    checkedAt: null,
    checkMethod: null,
    synthetic: true,
    createdAt: at,
    textFingerprint: null,
    via: null,
  },
  competencies: [{ jobId: SENIOR_AI, competencyId, level: 4 }],
});

const row = (n: number, backedScore: number, upperBound: number, cited: RankingRow['cited']): RankingRow => ({
  candidateId: person(n),
  rank: n,
  backedScore,
  upperBound,
  verifiedScore: null,
  skills: [],
  meetsNeed: 1,
  competencyCount: 2,
  confidence: 'Medium',
  missingCritical: n === 1 ? [] : [EVAL],
  gaps: [],
  cited,
  band: null,
  assessedAt: at,
});

/** `count` assessed candidates in rank order; the first cites a repository, the last rests on a CV claim only. */
function seedRanking(count: number) {
  const rows = Array.from({ length: count }, (_, i) =>
    row(i + 1, 90 - i, 95 - i, { competencyId: LLM, itemId: `item-${i + 1}`, level: 4, claim: false }),
  );
  rows[count - 1] = row(count, 0, 60, { competencyId: EVAL, itemId: `item-${count}`, level: 3, claim: true });
  h.assessment.listRanking.mockResolvedValue({ status: 'ranked', rubricVersionId: RUBRIC, rows });
  h.intake.listApplicationsForJob.mockResolvedValue(
    rows.map((r, i) => ({
      applicationId: `app-${i}`,
      personId: r.candidateId,
      displayName: i === 0 ? 'Sara Al Qahtani' : `Synthetic Applicant ${i + 1}`,
      stage: 'new',
      receivedAt: at,
      source: 'upload',
    })),
  );
  h.evidence.listEvidenceForCandidate.mockImplementation(async (_ctx, candidateId: string) => {
    const n = Number(candidateId.slice(-4));
    return [
      n === count
        ? item(`item-${n}`, candidateId, EVAL, { provenance: 'claim', strength: 'claim', kind: 'cv', label: 'CV' })
        : item(`item-${n}`, candidateId, LLM),
    ];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  ctx.role = 'admin';
  // The app's rules: interviewers never see a ranking (`evidence.matrix`); a hiring owner needs a grant (none here).
  h.authorize.mockImplementation(async (c: { role: Role }, action: string) => {
    if (action === 'evidence.matrix' && (c.role === 'interviewer' || c.role === 'hiring_owner'))
      throw new ForbiddenError();
  });
  h.jobs.getJob.mockImplementation(async (_ctx, id: string) =>
    [SENIOR_AI, PLATFORM].includes(id) ? { id, title: 'Senior AI Engineer', clientId: null } : null,
  );
  h.approvedRubric.mockResolvedValue({
    id: RUBRIC,
    competencies: [
      { id: EVAL, name: 'Evaluation design' },
      { id: LLM, name: 'LLM systems' },
    ],
  });
  seedRanking(25);
  // Everyone assessed and nothing pending unless a test says otherwise (AIV-P1-246).
  h.assessment.countAssessed.mockImplementation(async (_ctx: unknown, [jobId]: string[]) => ({
    [jobId ?? '']: ((await h.intake.listApplicationsForJob()) as unknown[]).length,
  }));
  h.evidence.listCvStatuses.mockImplementation(async (_ctx: unknown, _jobId: string, ids: string[]) =>
    ids.map((candidateId) => ({
      candidateId,
      cv: { sourceId: 's', fileId: 'f', status: 'parsed' },
      mappingFailed: null,
    })),
  );
  h.evidence.countPendingReads.mockResolvedValue(0);
});

/** Every key the schema could ever let out, at any depth. */
function keysOf(schema: z.ZodType): string[] {
  if (schema instanceof z.ZodObject)
    return Object.entries(schema.shape).flatMap(([key, value]) => [key, ...keysOf(value as z.ZodType)]);
  if (schema instanceof z.ZodArray) return keysOf(schema.element as z.ZodType);
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) return keysOf(schema.unwrap() as z.ZodType);
  return [];
}
const FORBIDDEN_KEY = /email|phone|address|url|excerpt|file|blob|note|transcript|cv|login|profile|span/i;
// What a result must never hold, whatever its field names (ADR-021 point 1).
const leaks = (json: string) => [
  json.includes('@example.com'),
  json.includes('+971'),
  json.includes('Planted CV sentence'),
  json.includes('github.com'),
  json.includes('file-1'),
];

describe('Scenario: Nothing outside ADR-021 leaves (the schemas)', () => {
  // SAFETY: mutation check: added `email: z.string()` to getRankingOutput's candidates -> this test failed
  it.each([
    ['get_ranking', getRankingOutput],
    ['get_candidate_evidence', getCandidateEvidenceOutput],
  ])('%s has no field for contact details, CV text, excerpts, files or links to sources', (_name, schema) => {
    expect(keysOf(schema).filter((key) => FORBIDDEN_KEY.test(key) && key !== 'link')).toEqual([]);
  });
});

describe('get_ranking', () => {
  it('Scenario: The ranking shows backed scores, claim ranges, bases and citations', async () => {
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getRankingOutput>;
    expect(out.candidates).toHaveLength(20);
    expect(out.candidates.map((c) => c.rank)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(out.candidates[0]).toEqual({
      candidateId: person(1),
      name: 'Sara Al Qahtani',
      rank: 1,
      score: {
        backed: 90,
        upTo: 95,
        basis: 'observed',
        text: '90 of 100 backed by evidence · up to 95 if claims hold',
      },
      reason: {
        text: 'Largest part of the evidence score: LLM systems, proven at 4 of 5.',
        claim: false,
        citation: {
          kind: 'Repository',
          label: 'llm-eval-harness',
          date: '2026-11-20',
          link: `${ORIGIN}/app/candidates/${person(1)}?job=${SENIOR_AI}#evidence-item-1`,
        },
      },
      gaps: [],
      link: `${ORIGIN}/app/candidates/${person(1)}?job=${SENIOR_AI}`,
    });
    expect(out.candidates[1]?.gaps).toEqual(['Evaluation design']);
    expect(text(result)).toContain('Ranking orders your attention. Nobody is rejected automatically.');
    expect(text(result)).toContain('Thin evidence is a gap to close, not a reason to reject.');
  });

  // SAFETY: mutation check: sliced every page from 0 (ignored `cursor`) -> this test failed (candidates 21 to 25 never listed)
  // SAFETY: mutation check: never set `nextCursor` -> this test failed (only the first 20 listed)
  it('Scenario: Lower-ranked candidates stay reachable: paging returns everyone exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await getRanking.call(caller, { jobId: SENIOR_AI, ...(cursor && { cursor }) });
      const out = result.structuredContent as z.output<typeof getRankingOutput>;
      seen.push(...out.candidates.map((c) => c.candidateId));
      cursor = out.nextCursor;
      if (cursor) expect(text(result)).toContain(`cursor "${cursor}"`);
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 25 }, (_, i) => person(i + 1)));
  });

  // SAFETY: mutation check: showed upperBound as the backed figure -> this test failed
  it('Scenario: A claim with nothing to inspect counts zero', async () => {
    const result = await getRanking.call(caller, { jobId: SENIOR_AI, cursor: '20' });
    const last = (result.structuredContent as z.output<typeof getRankingOutput>).candidates.at(-1);
    expect(last?.score.text).toBe('0 of 100 backed by evidence · up to 60 if claims hold');
    expect(last?.reason).toMatchObject({
      claim: true,
      text: 'No work inspected yet. Largest claim: Evaluation design, claimed at 3 of 5. A claim counts 0.',
    });
  });

  // AIV-P1-238: the ranking widget parses exactly what the tool sends; a drift would leave it blank inside the hosts.
  it('the ranking widget reads every page the tool sends, rows, cursor and claim reasons alike', async () => {
    const view = firstPage((await getRanking.call(caller, { jobId: SENIOR_AI })).structuredContent);
    expect(view?.rows).toHaveLength(20);
    expect(view?.nextCursor).toBe('20');
    const next = await getRanking.call(caller, { jobId: SENIOR_AI, cursor: '20' });
    const all = withNextPage(view ?? expect.fail('the widget could not read the first page'), next.structuredContent);
    expect(all.rows).toHaveLength(25);
    expect(all.rows.at(-1)?.reason?.claim).toBe(true);
  });

  it('Scenario: Nothing outside ADR-021 leaves (the result)', async () => {
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    expect(leaks(JSON.stringify(result))).toEqual([false, false, false, false, false]);
  });

  it('Scenario: A job with no assessments yet', async () => {
    h.assessment.listRanking.mockResolvedValue({ status: 'ranked', rubricVersionId: RUBRIC, rows: [] });
    const result = await getRanking.call(caller, { jobId: PLATFORM });
    expect(result.structuredContent).toMatchObject({ candidates: [], basis: 'not_yet_available', total: 0 });
    expect(text(result)).toBe('No one is assessed yet. Ask again when Credalent has read the CVs.');
  });

  it('a cursor past the end lists no one, with no "26 to 25" line and no next cursor', async () => {
    const result = await getRanking.call(caller, { jobId: SENIOR_AI, cursor: '30' });
    expect(result.structuredContent).toMatchObject({ candidates: [], total: 25, basis: 'observed' });
    expect((result.structuredContent as { nextCursor?: string }).nextCursor).toBeUndefined();
    expect(text(result)).toBe('Ranking orders your attention. Nobody is rejected automatically.');
  });

  // SAFETY: mutation check: declared get_ranking with `candidate.view` -> the interviewer case failed (the ranking came back)
  it.each<[string, Role, boolean]>([
    ['Ayesha Perera (admin)', 'admin', true],
    ['Hana Owner (hiring owner, no jobs granted)', 'hiring_owner', false],
    ['Rami Panel (interviewer)', 'interviewer', false],
  ])('Scenario Outline: Who may see the ranking: %s', async (_who, role, sees) => {
    ctx.role = role;
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    if (sees) expect(result.isError).toBeUndefined();
    else {
      expect(result).toEqual(REFUSED);
      expect(h.assessment.listRanking).not.toHaveBeenCalled();
    }
  });

  it('a job the member cannot see is refused before anything is read', async () => {
    const result = await getRanking.call(caller, { jobId: person(999) });
    expect(result).toEqual(REFUSED);
    expect(h.authorize).not.toHaveBeenCalled();
  });

  it('Scenario: The call is audited', async () => {
    await getRanking.call(caller, { jobId: SENIOR_AI });
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: MERIDIAN }), {
      action: 'connector.tool_called',
      subject: { type: 'job', id: SENIOR_AI },
      after: { count: 20, tool: 'get_ranking', client: 'Claude' },
    });
  });
});

/** Sara's result: Evaluation design proven 3 of 5 (needs 4) and claimed 4; LLM systems backed by a CV claim only. */
function seedSara(over: Partial<StoredAssessment> = {}) {
  const repo = item('item-repo', SARA, EVAL);
  const claim = item('item-claim', SARA, EVAL, { provenance: 'claim', strength: 'claim', kind: 'cv', label: 'CV' });
  const llmClaim = item('item-llm', SARA, LLM, { provenance: 'claim', strength: 'claim', kind: 'cv', label: 'CV' });
  const disagree = item('item-disagree', SARA, LLM, { provenance: 'contradictory', strength: 'medium' });
  h.evidence.listEvidenceForCandidate.mockResolvedValue([repo, claim, llmClaim, disagree]);
  h.assessment.getLatestAssessment.mockResolvedValue({
    rubricVersionId: RUBRIC,
    backedScore: 36,
    upperBound: 64,
    competencies: [
      {
        competencyId: EVAL,
        weightPercent: 60,
        levelNeeded: 4,
        mandatory: true,
        proven: { level: 3, itemIds: ['item-repo'] },
        claimedLevel: 4,
        claimItemIds: ['item-claim'],
      },
      {
        competencyId: LLM,
        weightPercent: 40,
        levelNeeded: 3,
        mandatory: true,
        proven: { level: 0, itemIds: [] },
        claimedLevel: 3,
        claimItemIds: ['item-llm'],
      },
    ],
    ...over,
  });
}

describe('get_candidate_evidence', () => {
  beforeEach(() => {
    seedRanking(3);
    h.intake.listApplicationsForJob.mockImplementation(async (_ctx, jobId: string) =>
      jobId === SENIOR_AI ? [{ applicationId: 'app-sara', personId: SARA, displayName: 'Sara Al Qahtani' }] : [],
    );
    seedSara();
  });

  it('Scenario: Every competency score cites its source and states its limit', async () => {
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getCandidateEvidenceOutput>;
    expect(out.score).toEqual({
      backed: 36,
      upTo: 64,
      basis: 'observed',
      text: '36 of 100 backed by evidence · up to 64 if claims hold',
    });
    expect(out.competencies[0]).toMatchObject({
      name: 'Evaluation design',
      text: 'Proven 3 of 5. Up to 4 if claims hold. The job needs 4: 1 short.',
      // The inspected item's limit; the claim beside it states none, nothing was inspected.
      limits: ['Authorship unverified.'],
    });
    expect(text(result)).toContain('  What it does not show: Authorship unverified.');
    expect(out.competencies[0]?.evidence[0]).toEqual({
      provenance: 'Sent by the candidate',
      strength: 'Strong',
      provenanceKind: 'submitted',
      strengthKind: 'strong',
      counts: 'backed',
      text: 'Repository · llm-eval-harness · Strong · Sent by the candidate',
      citation: {
        kind: 'Repository',
        label: 'llm-eval-harness',
        date: '2026-11-20',
        link: `${ORIGIN}/app/candidates/${SARA}?job=${SENIOR_AI}#evidence-item-repo`,
      },
    });
  });

  // SAFETY: mutation check: marked every cited item `backed` (ignored `highlighted`) -> this test failed
  it('Scenario: Claims are labelled and count zero', async () => {
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getCandidateEvidenceOutput>;
    const llm = out.competencies.find((c) => c.name === 'LLM systems');
    // Work was looked at (the contradicted item), so it is a shortfall, as on the profile (AIV-P1-257).
    expect(llm?.text).toBe('Proven 0 of 5. Up to 3 if claims hold. The job needs 3: 3 short.');
    expect(llm?.evidence[0]).toMatchObject({
      counts: 'claimed',
      strength: 'Claim only',
      text: 'CV claim · nothing to inspect · counts zero',
    });
    // Contradictions stay visible and count nowhere.
    expect(llm?.evidence[1]).toMatchObject({ counts: 'nothing', provenance: 'Sources disagree' });
  });

  // SAFETY: mutation check: ignored `inspected` (always the "N short" detail) -> this test failed
  it('a competency with nothing inspected reads "Not inspected yet", never "N short", and stays a gap', async () => {
    seedSara();
    const items = (await h.evidence.listEvidenceForCandidate()) as EvidenceItemView[];
    h.evidence.listEvidenceForCandidate.mockResolvedValue(items.filter((i) => i.id !== 'item-disagree'));
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getCandidateEvidenceOutput>;
    expect(out.competencies.find((c) => c.name === 'LLM systems')?.text).toBe(
      'Not inspected yet. Up to 3 if claims hold. The job needs 3.',
    );
    expect(out.gaps.map((g) => g.competency)).toContain('LLM systems');
  });

  it("a citation's date is the workspace's day, not UTC's", async () => {
    seedSara();
    const [repo] = (await h.evidence.listEvidenceForCandidate()) as EvidenceItemView[];
    // 22:30 UTC on 19 November is 02:30 on 20 November in Dubai.
    if (repo) repo.source.capturedAt = new Date('2026-11-19T22:30:00Z');
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getCandidateEvidenceOutput>;
    expect(out.competencies[0]?.evidence[0]?.citation.date).toBe('2026-11-20');
  });

  it('"verified" words only with a second, independent source', async () => {
    seedSara();
    const [repo] = (await h.evidence.listEvidenceForCandidate()) as EvidenceItemView[];
    if (repo) repo.provenance = 'corroborated';
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    const out = result.structuredContent as z.output<typeof getCandidateEvidenceOutput>;
    expect(out.competencies[0]?.evidence[0]?.provenance).toBe('Confirmed by a second source');
    expect(JSON.stringify(out.competencies[1])).not.toContain('Confirmed');
  });

  it('links the candidate card (AIV-P1-239) for MCP Apps hosts', () => {
    expect(getCandidateEvidence.config).toMatchObject({
      _meta: { ui: { resourceUri: 'ui://credalent/candidate' } },
    });
  });

  it('Scenario: Gaps are next steps, not rejections', async () => {
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect((result.structuredContent as z.output<typeof getCandidateEvidenceOutput>).gaps).toEqual([
      { competency: 'Evaluation design', nextStep: 'Request evidence' },
      { competency: 'LLM systems', nextStep: 'Request evidence' },
    ]);
    expect(text(result)).toContain('Gap: Evaluation design. Next step: Request evidence.');
    expect(text(result)).not.toMatch(/unsuitable|reject(ed)? (her|him|them)|not a fit/i);
  });

  it('Scenario: Nothing outside ADR-021 leaves (the result)', async () => {
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect(leaks(JSON.stringify(result))).toEqual([false, false, false, false, false]);
  });

  // SAFETY: mutation check: `resource` returned the input's job without checking the application -> the first case failed
  it.each([
    ['a job she did not apply to', SARA, PLATFORM],
    ['a candidate id from another workspace', person(4242), SENIOR_AI],
  ])('Scenario: A candidate from another job or workspace is refused: %s', async (_case, candidateId, jobId) => {
    const result = await getCandidateEvidence.call(caller, { candidateId, jobId });
    expect(result).toEqual(REFUSED);
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.assessment.getLatestAssessment).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it('an interviewer is refused', async () => {
    ctx.role = 'interviewer';
    expect(await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI })).toEqual(REFUSED);
    expect(h.evidence.listEvidenceForCandidate).not.toHaveBeenCalled();
  });

  it('Scenario: Not assessed yet', async () => {
    h.assessment.getLatestAssessment.mockResolvedValue(null);
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect(result.structuredContent).toMatchObject({
      state: 'reading',
      basis: 'not_yet_available',
      score: null,
      competencies: [],
    });
    expect(text(result)).toContain('Credalent is still reading the evidence.');
  });

  it('no scoring guide approved yet says so, not that the evidence is being read', async () => {
    h.approvedRubric.mockResolvedValue(null);
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect(result.structuredContent).toMatchObject({
      state: 'awaiting_rubric',
      basis: 'not_yet_available',
      score: null,
    });
    expect(text(result)).toContain("Nothing is ranked until the job's scoring guide is approved in Credalent.");
    expect(text(result)).not.toContain('still reading');
  });

  it('a result on an earlier scoring guide is not shown as the current score', async () => {
    seedSara({ rubricVersionId: person(77) });
    const result = await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect(result.structuredContent).toMatchObject({ basis: 'not_yet_available', score: null });
  });

  it('is audited with the candidate and the job, never what it returned', async () => {
    await getCandidateEvidence.call(caller, { candidateId: SARA, jobId: SENIOR_AI });
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      action: 'connector.tool_called',
      subject: { type: 'candidate', id: SARA },
      after: { jobId: SENIOR_AI, tool: 'get_candidate_evidence', client: 'Claude' },
    });
  });
});

// --- AIV-P1-246: get_job_progress, and the ranking's "still being assessed" line ---

/** `n` applicants, the i-th with the CV status `status(i)` (null: none yet); `mappingFailedAt` failed to map for good. */
function seedApplicants(n: number, status: (i: number) => string | null = () => 'parsed', mappingFailedAt = -1) {
  h.intake.listApplicationsForJob.mockResolvedValue(
    Array.from({ length: n }, (_, i) => ({
      applicationId: `app-${i}`,
      personId: person(i + 1),
      displayName: `Synthetic Applicant ${i + 1}`,
    })),
  );
  h.evidence.listCvStatuses.mockImplementation(async (_ctx: unknown, _jobId: string, ids: string[]) =>
    ids.map((candidateId, i) => {
      const cv = status(i);
      return {
        candidateId,
        cv: cv && { sourceId: `s${i}`, fileId: `f${i}`, status: cv },
        mappingFailed: i === mappingFailedAt ? 'failed' : null,
      };
    }),
  );
}
const assessedCount = (n: number) =>
  h.assessment.countAssessed.mockImplementation(async (_ctx: unknown, [jobId]: string[]) => ({ [jobId ?? '']: n }));
const observed = (value: number) => ({ value, basis: 'observed' });

describe('get_job_progress', () => {
  it('Scenario: Progress while CVs are read and assessed', async () => {
    // 3 assessed (parsed), 6 pending and 1 waiting being read, 1 unreadable, and 1 whose mapping failed.
    seedApplicants(12, (i) => (i < 4 ? 'parsed' : i < 10 ? 'pending' : i === 10 ? 'waiting' : 'unreadable'), 3);
    assessedCount(3);
    h.evidence.countPendingReads.mockResolvedValue(3);
    const result = await getJobProgress.call(caller, { jobId: PLATFORM });
    const link = `${ORIGIN}/app/jobs/${PLATFORM}`;
    expect(result.structuredContent).toMatchObject({
      received: observed(12),
      beingRead: observed(7),
      waiting: observed(1),
      assessed: observed(3),
      unreadable: observed(1),
      failed: observed(1),
      stillAssessing: observed(7),
      evidenceStillCollecting: observed(3),
      link,
    });
    expect(text(result)).toBe(
      [
        "12 CVs received: 3 assessed, 7 still being assessed (1 waiting for tomorrow's AI allowance), 1 could not be read automatically, 1 failed.",
        'Evidence collection is still running for 3 sources.',
        `2 CVs need a person: open the job in Credalent to read or retry them: ${link}`,
      ].join('\n'),
    );
    // Counted over the job's own applicants, authorised on the stored job.
    expect(h.evidence.countPendingReads).toHaveBeenCalledWith(expect.anything(), PLATFORM, expect.any(Array));
    expect(h.authorize).toHaveBeenCalledWith(expect.anything(), 'evidence.matrix', {
      jobId: PLATFORM,
      clientId: null,
    });
  });

  it('Scenario: Counts only, never who', async () => {
    seedApplicants(12, (i) => (i < 9 ? 'parsed' : 'pending'));
    const result = await getJobProgress.call(caller, { jobId: PLATFORM });
    expect(JSON.stringify(result)).not.toMatch(/Synthetic Applicant|@example\.com|0190d4a2-0000-7000-8000-0000000000/);
    // SAFETY: mutation check: added `candidateIds: z.array(z.uuid())` to getJobProgressOutput -> this test failed
    expect(keysOf(getJobProgressOutput).filter((k) => /name|id$|ids|email|file|cv|candidate|person/i.test(k))).toEqual(
      [],
    );
    // Not about a candidate: no connector.tool_called entry (ADR-021 point 4).
    expect(h.record).not.toHaveBeenCalled();
  });

  it('Scenario: Everything finished', async () => {
    seedApplicants(12);
    const result = await getJobProgress.call(caller, { jobId: PLATFORM });
    expect(result.structuredContent).toMatchObject({ received: observed(12), assessed: observed(12) });
    expect(text(result)).toBe('All 12 CVs are assessed. Ask me for the ranking.');
  });

  it('Scenario: A job with no CVs yet', async () => {
    seedApplicants(0);
    const result = await getJobProgress.call(caller, { jobId: PLATFORM });
    expect(result.structuredContent).toMatchObject({ received: observed(0), assessed: observed(0) });
    expect(text(result)).toBe('No CVs yet. Ask me for an upload link to add some.');
  });

  // SAFETY: mutation check: get_job_progress declared with 'job.view' -> the hiring owner and interviewer rows failed
  it.each([
    ['Ayesha Perera (admin)', 'admin', true],
    ['Hana Owner (hiring owner, no jobs granted)', 'hiring_owner', false],
    ['Rami Panel (interviewer)', 'interviewer', false],
  ] as const)('Scenario Outline: Who may see progress: %s', async (_member, role, sees) => {
    ctx.role = role;
    seedApplicants(12);
    const result = await getJobProgress.call(caller, { jobId: PLATFORM });
    if (sees) expect(result.isError).toBeUndefined();
    else {
      expect(result).toEqual(REFUSED);
      expect(h.evidence.listCvStatuses).not.toHaveBeenCalled();
    }
  });
});

describe('get_ranking: still being assessed (AIV-P1-246)', () => {
  it('Scenario: The ranking says how many are still being assessed', async () => {
    seedRanking(9);
    const ranked = (await h.intake.listApplicationsForJob()) as object[];
    h.intake.listApplicationsForJob.mockResolvedValue([
      ...ranked,
      ...[10, 11, 12].map((n) => ({
        applicationId: `app-${n}`,
        personId: person(n),
        displayName: `Synthetic Applicant ${n}`,
      })),
    ]);
    assessedCount(9);
    h.evidence.listCvStatuses.mockImplementation(async (_ctx: unknown, _jobId: string, ids: string[]) =>
      ids.map((candidateId, i) => ({
        candidateId,
        cv: { sourceId: `s${i}`, fileId: `f${i}`, status: i < 9 ? 'parsed' : 'pending' },
        mappingFailed: null,
      })),
    );
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    expect(text(result).split('\n')[0]).toBe('3 of 12 still being assessed. The ranking will change as they finish.');
    // The line needs no evidence reads.
    expect(h.evidence.countPendingReads).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      progress: { stillAssessing: 3, received: 12, basis: 'observed' },
    });
  });

  it('Scenario: Everything finished: no "still being assessed" line', async () => {
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    expect(text(result)).not.toContain('still being assessed');
    expect(result.structuredContent).not.toHaveProperty('progress');
  });

  it('no line while the scoring guide waits for approval: nothing is ranked yet', async () => {
    h.assessment.listRanking.mockResolvedValue({ status: 'awaiting_rubric' });
    assessedCount(0);
    const result = await getRanking.call(caller, { jobId: SENIOR_AI });
    expect(text(result)).toBe("Nothing is ranked until the job's scoring guide is approved in Credalent.");
  });
});
