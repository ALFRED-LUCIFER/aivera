import { getTranslations } from '@credalent/i18n';
import { describe, expect, it } from 'vitest';
import {
  clientOf,
  getJobOutput,
  getJobResult,
  listJobsOutput,
  listJobsResult,
  listWorkspacesOutput,
  listWorkspacesResult,
  rubricStatus,
  switchWorkspaceOutput,
} from './tools';

describe('clientOf: the assistant behind a grant, from its client id', () => {
  it.each([
    ['https://chatgpt.com/oauth/client.json', 'ChatGPT'],
    ['https://claude.ai/oauth/mcp-client-metadata.json', 'Claude'],
    ['https://mcp.anthropic.com/client.json', 'Claude'],
    // SAFETY: mutation check: matched with endsWith(name) without the dot -> this case failed (named Claude)
    ['https://notclaude.ai/client.json', 'other'],
    ['https://claude.ai.credalent.example/client.json', 'other'],
    ['b7f0c1d2-random-dcr-id', 'other'],
  ])('%s is %s', (clientId, client) => {
    expect(clientOf(clientId)).toBe(client);
  });
});

// AIV-P1-229: the read tools' results, structured and as the text a text-only host shows. Synthetic cast (personas.md).
const t = await getTranslations('en', 'Asia/Dubai');
const ORIGIN = 'https://app.credalent.example';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c001';
const GULF = '0190d4a2-0000-7000-8000-00000000c002';
const AI_ENGINEER = '0190d4a2-0000-7000-9000-000000001001';
const PRODUCT_MANAGER = '0190d4a2-0000-7000-9000-000000001002';
const DESIGNER = '0190d4a2-0000-7000-9000-000000001003';
const competency = (name: string, weightPercent: number, levelNeeded: number) => ({
  name,
  weightPercent,
  levelNeeded,
  evidenceExpected: 'A shipped design system.',
  type: 'mandatory' as const,
  origin: 'from_description' as const,
});

describe('list_workspaces', () => {
  it("names each workspace with the member's role in it, whether ChatGPT and Claude are on, the active one marked", () => {
    const result = listWorkspacesResult(t, ORIGIN, MERIDIAN, [
      { id: MERIDIAN, name: 'Meridian Talent', role: 'admin', connectorEnabled: true },
      { id: GULF, name: 'Gulf Talent Partners', role: 'recruiter', connectorEnabled: false },
    ]);
    expect(listWorkspacesOutput.parse(result).workspaces).toEqual([
      { id: MERIDIAN, name: 'Meridian Talent', role: 'Workspace admin', on: true, active: true },
      { id: GULF, name: 'Gulf Talent Partners', role: 'Recruiter', on: false, active: false },
    ]);
    expect(result.summary).toBe(
      'Meridian Talent · Workspace admin · ChatGPT and Claude on · active\n' +
        'Gulf Talent Partners · Recruiter · ChatGPT and Claude off',
    );
  });

  it('marks none active when the member has no active workspace', () => {
    const result = listWorkspacesResult(t, ORIGIN, null, [
      { id: GULF, name: 'Gulf Talent Partners', role: 'recruiter', connectorEnabled: true },
    ]);
    expect(result.workspaces.map((w) => w.active)).toEqual([false]);
  });

  // AIV-P1-245: "When Claude calls list_workspaces, Then it returns no workspaces and the same link".
  it('none: an empty list, with the no-workspace copy and the link to create one', () => {
    expect(listWorkspacesResult(t, ORIGIN, null, [])).toEqual({
      workspaces: [],
      summary:
        'You are signed in and not in a workspace yet. Create your workspace in Credalent: https://app.credalent.example/app\n' +
        'Joining a team instead? Ask your workspace admin to add you to their workspace.',
    });
  });

  it('switch_workspace names the workspace only, by id and name', () => {
    expect(
      switchWorkspaceOutput.parse({
        workspace: { id: GULF, name: 'Gulf Talent Partners', type: 'agency' },
        summary: '',
      }),
    ).toEqual({ workspace: { id: GULF, name: 'Gulf Talent Partners' }, summary: '' });
  });
});

describe('the scoring guide status', () => {
  it.each([
    [{ approved: true, latest: 'draft' }, 'approved'],
    [{ approved: false, latest: 'awaiting_approval' }, 'awaiting_approval'],
    [{ approved: false, latest: 'returned' }, 'returned'],
    [{ approved: false, latest: 'draft' }, 'draft'],
    [{ approved: false, latest: null }, 'draft'],
  ] as const)('%o reads %s', (state, status) => {
    expect(rubricStatus(state)).toBe(status);
  });
});

describe('list_jobs', () => {
  const aiEngineer = {
    id: AI_ENGINEER,
    title: 'Senior AI Engineer',
    stage: 'round_1',
    rubric: { approved: true, latest: 'approved' },
    client: null,
    assessed: 64,
  } as const;

  it('Scenario: List jobs: stage, assessed count, scoring guide status and a deep link with an opaque id', () => {
    const result = listJobsResult(t, ORIGIN, [aiEngineer]);
    expect(listJobsOutput.parse(result).jobs).toEqual([
      {
        id: AI_ENGINEER,
        title: 'Senior AI Engineer',
        client: null,
        stage: 'Round 1 interviews',
        stageKey: 'round_1',
        rubricStatus: 'Approved',
        assessed: 64,
        link: `${ORIGIN}/app/jobs/${AI_ENGINEER}`,
      },
    ]);
    expect(result.summary).toBe(
      `Senior AI Engineer · Round 1 interviews · 64 assessed · scoring guide Approved · ${ORIGIN}/app/jobs/${AI_ENGINEER}`,
    );
  });

  it("names an agency job's client when the member may see it", () => {
    const pm = { ...aiEngineer, id: PRODUCT_MANAGER, title: 'Senior Product Manager, Payments', client: 'Falcon Pay' };
    expect(listJobsResult(t, ORIGIN, [pm]).summary).toMatch(/^Senior Product Manager, Payments · Falcon Pay · Round 1/);
  });

  it('Scenario: Empty state', () => {
    expect(listJobsResult(t, ORIGIN, [])).toEqual({
      jobs: [],
      summary: 'No jobs yet. Ask me to create one, or add one in Credalent.',
    });
  });

  it('the output schema drops every field it does not name', () => {
    const parsed = listJobsOutput.parse({
      ...listJobsResult(t, ORIGIN, [aiEngineer]),
      workspaceId: MERIDIAN,
    });
    expect(Object.keys(parsed)).toEqual(['jobs', 'summary']);
  });
});

describe('get_job', () => {
  const designer = {
    id: DESIGNER,
    title: 'Senior Product Designer',
    team: 'Design',
    location: 'Abu Dhabi',
    stage: 'defining_rubric',
  } as const;

  it('Scenario: Show a job with its rubric status: a draft, its competencies and a link to the scoring guide', () => {
    const result = getJobResult(t, ORIGIN, designer, [
      { status: 'draft', competencies: [competency('Interaction design', 60, 4), competency('Design systems', 40, 3)] },
    ]);
    expect(getJobOutput.parse(result)).toEqual({
      ...designer,
      stage: 'Writing the scoring guide',
      rubricStatus: 'Draft',
      competencies: [
        { name: 'Interaction design', weightPercent: 60, levelNeeded: 4 },
        { name: 'Design systems', weightPercent: 40, levelNeeded: 3 },
      ],
      link: `${ORIGIN}/app/jobs/${DESIGNER}`,
      rubricLink: `${ORIGIN}/app/jobs/${DESIGNER}/rubric`,
      summary: [
        'Senior Product Designer · Design · Abu Dhabi · Writing the scoring guide · scoring guide Draft',
        'Interaction design: weight 60%, level 4 needed',
        'Design systems: weight 40%, level 3 needed',
        `Open the job: ${ORIGIN}/app/jobs/${DESIGNER}`,
        `Open its scoring guide: ${ORIGIN}/app/jobs/${DESIGNER}/rubric`,
      ].join('\n'),
    });
  });

  it("shows the approved version's competencies while a newer version waits for approval", () => {
    const result = getJobResult(t, ORIGIN, { ...designer, stage: 'collecting_evidence' }, [
      { status: 'awaiting_approval', competencies: [competency('Research', 100, 5)] },
      { status: 'approved', competencies: [competency('Interaction design', 100, 4)] },
    ]);
    expect(result.rubricStatus).toBe('Approved');
    expect(result.competencies).toEqual([{ name: 'Interaction design', weightPercent: 100, levelNeeded: 4 }]);
  });

  it('reads "Waiting for approval" for a first version sent to the hiring owner', () => {
    expect(getJobResult(t, ORIGIN, designer, [{ status: 'awaiting_approval', competencies: [] }]).rubricStatus).toBe(
      'Waiting for approval',
    );
  });
});
