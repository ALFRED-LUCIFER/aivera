import { DbQueryError } from '@credalent/db/client';
import { InterviewError } from '@credalent/interviews';
import { ForbiddenError } from '@credalent/workspaces';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chooseForInterview,
  getInterviewLinks,
  listInterviewsToSchedule,
  scheduleInterview,
  sendInterviewInvitation,
} from './interviews.ts';

// AIV-P1-236, AIV-P1-237, AIV-P1-247, AIV-P1-248: the interview tools through the real `mcpTool` and `mcpWriteTool`
// guards. The modules are stand-ins (the confirmations a map); the read-only clash check, the choice with its schedule
// in one transaction, the connector's audit entries and row-level security run on PostgreSQL in
// tests/integration/src/choose-for-interview.test.ts ("From the assistant"). Synthetic cast (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e240'; // Ayesha Perera, recruiter
const RAMI = '0190d4a2-0000-7000-8000-00000000e241'; // Rami Panel, interviewer
const NOOR = '0190d4a2-0000-7000-8000-00000000e242'; // Noor Panel, interviewer granted no job
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c240';
const JOB = '0190d4a2-0000-7000-9000-000000002401';
const SARA = '0190d4a2-0000-7000-9000-0000000024aa';
const ARJUN = '0190d4a2-0000-7000-9000-0000000024bb';
const SARA_APP = '0190d4a2-0000-7000-9000-0000000024a1';
const INTERVIEW = '0190d4a2-0000-7000-9000-000000002460';
const TEAMS = 'https://teams.microsoft.com/l/meetup-join/synthetic';
const AT = '2026-12-08T06:00:00Z';
const ORIGIN = 'https://app.credalent.example';
const NOTHING_CHANGES = 'Nothing changes until you confirm.';
const UNCONFIRMED = 'This preview has expired or changed. Ask me to prepare it again.';
const REFUSED = 'You do not have access to this. Ask your workspace admin.';
const CLASH = 'Rami Panel has another interview at 10:30. Schedule anyway?';

const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'recruiter' as string, tx: {} };
const caller = { userId: AYESHA, grantId: 'grant-1', workspaceChosen: false, client: 'Claude' as const };
const schedule = (args: object) => scheduleInterview.call(caller, args);
const links = () => getInterviewLinks.call(caller, { jobId: JOB });
const choose = (args: object) => chooseForInterview.call(caller, args);
const invite = (args: object) => sendInterviewInvitation.call(caller, args);

const confirmations = vi.hoisted(
  () => new Map<string, { userId: string; tool: string; input: string; used: boolean }>(),
);
const writes = vi.hoisted(() => [] as string[]);
const workspaces = vi.hoisted(() => ({
  activeWorkspace: async () => '0190d4a2-0000-7000-8000-00000000c240',
  listMyWorkspaces: async () => [
    { id: '0190d4a2-0000-7000-8000-00000000c240', name: 'Meridian Talent', status: 'active' },
  ],
  withWorkspace: vi.fn(),
  authorize: vi.fn(),
  getSettings: async () => ({ connectorEnabled: true }),
  getWorkspace: async () => ({ name: 'Meridian Talent' }),
  getMembership: async () => ({ title: null }),
  listMembers: vi.fn(),
  listJobGrants: vi.fn(),
  prepareConfirmation: vi.fn(),
  useConfirmation: vi.fn(),
}));
const interviews = vi.hoisted(() => ({
  getInterview: vi.fn(),
  checkSchedule: vi.fn(),
  scheduleInterview: vi.fn(),
  listInterviews: vi.fn(),
  getRoundPlan: vi.fn(),
}));
const intake = vi.hoisted(() => ({ listApplicationsForJob: vi.fn(), chooseForInterview: vi.fn() }));
const jobs = vi.hoisted(() => ({ getJob: vi.fn(), listRubricVersions: vi.fn() }));
const fake = vi.hoisted(() => ({ outbound: true, queueEmail: vi.fn(), record: vi.fn(), person: vi.fn() }));
const names = vi.hoisted<Record<string, string | null>>(() => ({
  '0190d4a2-0000-7000-8000-00000000e240': 'Ayesha Perera',
  '0190d4a2-0000-7000-8000-00000000e241': 'Rami Panel',
}));
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
vi.mock('@/server/interviews', () => ({ getInterviews: () => interviews }));
vi.mock('@/server/intake', () => ({ getIntake: () => intake }));
vi.mock('@/server/jobs', () => ({
  getJobs: () => jobs,
  getApprovedRubricReads: () => ({ approvedRubric: async () => null }),
}));
vi.mock('@/server/auth', () => ({
  getIdentity: () => ({
    getUser: async (id: string) => ({ displayName: names[id] ?? null, email: 'member@example.com' }),
  }),
}));
vi.mock('@/server/operator', () => ({ getAudit: () => ({ record: fake.record }) }));
vi.mock('@/server/people', () => ({ getCandidates: () => ({ getPerson: fake.person }) }));
vi.mock('@/server/notifications', () => ({
  getNotifications: () =>
    fake.outbound
      ? { notifications: { queueEmail: fake.queueEmail, deleteUrl: () => 'https://credalent.example/l/delete/tok' } }
      : null,
  senderFor: async () => ({ name: 'Ayesha Perera', shortName: 'Ayesha', email: 'ayesha@example.com', workspace: 'M' }),
}));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));
// What the calls put on spans and in logs (AIV-P1-248 "Nothing personal in telemetry").
const telemetry = vi.hoisted(() => ({
  annotateSpan: vi.fn(),
  withSpan: (_name: string, fn: () => unknown) => fn(),
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@credalent/observability', async (actual) => ({ ...(await actual<object>()), ...telemetry }));

const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;
const confirmationOf = (result: { structuredContent?: unknown }) =>
  (result.structuredContent as { confirmationId?: string } | undefined)?.confirmationId;
const toSchedule = (over: Record<string, unknown> = {}) => ({
  id: INTERVIEW,
  applicationId: SARA_APP,
  jobId: JOB,
  candidateId: SARA,
  round: 1,
  roundName: null,
  interviewerUserId: AYESHA,
  scheduledAt: null,
  status: 'to_schedule',
  rubricVersionId: 'r1',
  competencyIds: [],
  meetingUrl: null,
  meetingTool: null,
  ...over,
});
const scheduled = (over: Record<string, unknown> = {}) =>
  toSchedule({
    scheduledAt: new Date(AT),
    status: 'scheduled',
    interviewerUserId: RAMI,
    meetingTool: 'teams',
    ...over,
  });
const sara = (stage = 'assessing') => ({
  applicationId: SARA_APP,
  personId: SARA,
  displayName: 'Sara Al Qahtani',
  stage,
});

beforeAll(() => {
  // A fixed now, before every slot in these tests (the invitation checks the time against the real clock).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T08:00:00Z'));
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  vi.clearAllMocks();
  confirmations.clear();
  writes.length = 0;
  fake.outbound = true;
  ctx.role = 'recruiter';
  workspaces.withWorkspace.mockImplementation((_s: object, _id: string, fn: (c: object) => unknown) => fn({ ...ctx }));
  workspaces.authorize.mockImplementation(async (c: { role: string }, action: string) => {
    if (action === 'interview.schedule' && c.role !== 'admin' && c.role !== 'recruiter') throw new ForbiddenError();
  });
  workspaces.listMembers.mockResolvedValue([
    { userId: AYESHA, role: 'recruiter', status: 'active' },
    { userId: RAMI, role: 'interviewer', status: 'active' },
    { userId: NOOR, role: 'interviewer', status: 'active' },
  ]);
  // Rami is on the job's panel; Noor Panel is granted no job.
  workspaces.listJobGrants.mockResolvedValue([{ userId: RAMI, jobId: JOB, clientId: null }]);
  workspaces.prepareConfirmation.mockImplementation(async (c: { userId: string }, tool: string, args: object) => {
    const id = `0190d4a2-0000-7000-a000-00000000000${confirmations.size}`;
    confirmations.set(id, { userId: c.userId, tool, input: JSON.stringify(args), used: false });
    return id;
  });
  workspaces.useConfirmation.mockImplementation(
    async (c: { userId: string }, id: string, tool: string, args: object) => {
      const found = confirmations.get(id);
      if (!found || found.used || found.userId !== c.userId || found.tool !== tool) return false;
      if (found.input !== JSON.stringify(args)) return false;
      found.used = true;
      return true;
    },
  );
  jobs.getJob.mockResolvedValue({ id: JOB, clientId: null, title: 'Senior AI Engineer' });
  jobs.listRubricVersions.mockResolvedValue([{ status: 'approved' }]);
  intake.listApplicationsForJob.mockResolvedValue([sara(), { ...sara(), applicationId: 'a-arjun', personId: ARJUN }]);
  intake.chooseForInterview.mockImplementation(
    async (_c: object, _i: object, options: { alongside?: (chosen: object[]) => Promise<void> }) => {
      const chosen = [{ applicationId: SARA_APP, interviewId: INTERVIEW }];
      await options.alongside?.(chosen);
      writes.push('stage_changed');
      return { chosen, skipped: [] };
    },
  );
  interviews.getInterview.mockResolvedValue(toSchedule());
  interviews.checkSchedule.mockResolvedValue({ clashAt: null });
  interviews.scheduleInterview.mockImplementation(async () => {
    writes.push('scheduled');
    return { status: 'scheduled' };
  });
  interviews.getRoundPlan.mockResolvedValue({ rounds: [{ name: null }] });
  fake.person.mockResolvedValue({ id: SARA, emails: ['sara.al.qahtani@example.com'] });
  fake.queueEmail.mockImplementation(async () => void writes.push('email'));
  fake.record.mockImplementation(async (_scope: object, entry: { action: string }) => void writes.push(entry.action));
});

describe('Feature: Schedule an interview from the assistant after a preview with its clash check (AIV-P1-236)', () => {
  const input = { interviewId: INTERVIEW, startsAt: AT, interviewerId: RAMI, meetingUrl: TEAMS };

  // SAFETY: mutation check: shownSchedule called scheduleInterview instead of checkSchedule -> this test failed
  it('Scenario: Preview, then schedule', async () => {
    const preview = await schedule(input);
    expect(text(preview)).toBe(
      [
        "Schedule Sara Al Qahtani's Round 1:",
        'Tue 8 Dec 2026, 10:00 Gulf Standard Time, with Rami Panel on Microsoft Teams',
        NOTHING_CHANGES,
      ].join('\n'),
    );
    expect(confirmationOf(preview)).toBeDefined();
    expect(interviews.scheduleInterview).not.toHaveBeenCalled();
    // SAFETY: mutation check: meetingTool set to the input's meetingUrl -> this test failed
    expect(JSON.stringify(preview)).not.toContain('teams.microsoft.com');

    const done = await schedule({ ...input, confirmationId: confirmationOf(preview) });
    expect(interviews.scheduleInterview).toHaveBeenCalledOnce();
    expect(interviews.scheduleInterview).toHaveBeenCalledWith(expect.anything(), {
      interviewId: INTERVIEW,
      scheduledAt: new Date(AT),
      interviewerUserId: RAMI,
      keepClash: false,
      meetingUrl: TEAMS,
    });
    expect(text(done)).toContain(`Send the invitation in Credalent: ${ORIGIN}/app/interviews/${INTERVIEW}`);
    expect(fake.queueEmail).not.toHaveBeenCalled();
    // The connector's entry is the last statement (AGENTS.md 3.6); scheduling's own entries come first.
    expect(writes).toEqual(['scheduled', 'connector.tool_called']);
    expect(fake.record).toHaveBeenLastCalledWith(expect.anything(), {
      action: 'connector.tool_called',
      subject: { type: 'interview', id: INTERVIEW },
      after: { tool: 'schedule_interview', client: 'Claude' },
    });
  });

  it('Scenario: A clash is shown and needs an explicit choice', async () => {
    interviews.checkSchedule.mockResolvedValue({ clashAt: new Date('2026-12-08T06:30:00Z') });
    interviews.scheduleInterview.mockImplementation(async (_c: object, args: { keepClash: boolean }) =>
      args.keepClash ? { status: 'scheduled' } : { status: 'clash', clashAt: new Date('2026-12-08T06:30:00Z') },
    );
    const preview = await schedule(input);
    expect(text(preview)).toContain(CLASH);
    const refused = await schedule({ ...input, confirmationId: confirmationOf(preview) });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe(CLASH);

    const kept = await schedule({ ...input, keepClash: true });
    await schedule({ ...input, keepClash: true, confirmationId: confirmationOf(kept) });
    expect(interviews.scheduleInterview).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ keepClash: true }),
    );
  });

  // SAFETY: mutation check: keepClash passed as `!!input.keepClash` without the previewed clash -> this test failed
  it('keeps only a clash the preview showed: keepClash with no clash schedules as usual', async () => {
    const preview = await schedule({ ...input, keepClash: true });
    await schedule({ ...input, keepClash: true, confirmationId: confirmationOf(preview) });
    expect(interviews.scheduleInterview).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ keepClash: false }),
    );
  });

  // SAFETY: mutation check: `confirms` returned the input alone -> this test failed
  it('a clash that appears after the preview makes the confirm stale, and nothing is scheduled', async () => {
    const preview = await schedule(input);
    interviews.checkSchedule.mockResolvedValue({ clashAt: new Date('2026-12-08T06:30:00Z') });
    expect(text(await schedule({ ...input, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(interviews.scheduleInterview).not.toHaveBeenCalled();
  });

  it.each([
    ['a start time in the past', new InterviewError('time_in_past'), 'Choose a time in the future.'],
    [
      'an interviewer not on the job',
      new InterviewError('interviewer_not_on_job'),
      'That interviewer is not on this job.',
    ],
    [
      'an interview that already has a time',
      new InterviewError('not_schedulable'),
      'This interview already has a time or has ended.',
    ],
  ])('Scenario Outline: Refusals in plain words: %s', async (_fault, error, message) => {
    interviews.checkSchedule.mockRejectedValue(error);
    const result = await schedule(input);
    expect(text(result)).toBe(message);
    expect(confirmationOf(result)).toBeUndefined();
    expect(workspaces.prepareConfirmation).not.toHaveBeenCalled();
  });

  it('Scenario Outline: Refusals in plain words: the meeting link "http://example.com/x", never echoed', async () => {
    const result = await schedule({ ...input, meetingUrl: 'http://example.com/x' });
    expect(text(result)).toBe('Use an https Microsoft Teams, Google Meet or Zoom link.');
    expect(confirmationOf(result)).toBeUndefined();
  });

  it('Scenario: Only people allowed to schedule', async () => {
    ctx.role = 'hiring_owner';
    expect(text(await schedule(input))).toBe(REFUSED);
    expect(interviews.checkSchedule).not.toHaveBeenCalled();
  });
});

describe('list_interviews_to_schedule (AIV-P1-236)', () => {
  // SAFETY: mutation check: the grantsCover filter removed (every active member listed) -> this test failed
  it('lists the job interviews waiting for a time and the interviewers on the job, by name and id, and audits the read', async () => {
    interviews.listInterviews.mockResolvedValue([
      toSchedule(),
      scheduled({ id: 'other' }),
      toSchedule({ jobId: 'j2' }),
    ]);
    const result = await listInterviewsToSchedule.call(caller, { jobId: JOB });
    expect(result.structuredContent).toMatchObject({
      interviews: [{ id: INTERVIEW, candidate: 'Sara Al Qahtani', round: 'Round 1' }],
      interviewers: [
        { id: AYESHA, name: 'Ayesha Perera' },
        { id: RAMI, name: 'Rami Panel' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('@example.com');
    expect(fake.record).toHaveBeenCalledWith(expect.anything(), {
      action: 'connector.tool_called',
      subject: { type: 'job', id: JOB },
      after: { count: 1, tool: 'list_interviews_to_schedule', client: 'Claude' },
    });
  });
});

describe('Feature: Reach the scorecard and the decision pack from the assistant (AIV-P1-237)', () => {
  beforeEach(() => {
    workspaces.authorize.mockResolvedValue(undefined);
    interviews.listInterviews.mockImplementation(async (_c: object, filter: string) =>
      filter === 'ongoing' ? [scheduled()] : [],
    );
  });

  it('Scenario: A recruiter gets both links', async () => {
    const result = await links();
    expect(text(result)).toBe(
      [
        'Sara Al Qahtani · Round 1 · Scheduled · Tue 8 Dec 2026, 10:00 Gulf Standard Time',
        `Fill in the Round 1 scorecard in Credalent: ${ORIGIN}/app/interviews/${INTERVIEW}`,
        `Record the decision in the decision pack in Credalent: ${ORIGIN}/app/jobs/${JOB}/pack`,
      ].join('\n'),
    );
  });

  // SAFETY: mutation check: the pack link given to every role -> this test failed
  it('Scenario: An interviewer sees only their own interviews and no pack link', async () => {
    ctx.role = 'interviewer';
    const result = await links();
    expect(result.structuredContent).toMatchObject({ packLink: null });
    expect(text(result)).not.toContain('decision pack');
  });

  it('Scenario: Nothing private is returned', async () => {
    interviews.listInterviews.mockResolvedValue([
      scheduled({ status: 'completed', meetingUrl: TEAMS, ratings: { x: 4 }, notes: 'Synthetic note' }),
    ]);
    const shown = JSON.stringify(await links());
    expect(shown).toContain('Submitted');
    expect(shown).not.toMatch(/teams\.microsoft\.com|Synthetic note|ratings|@example\.com/);
  });

  it('Scenario: Empty state', async () => {
    interviews.listInterviews.mockResolvedValue([]);
    expect(text(await links())).toContain('No interviews on this job yet.');
  });
});

describe('Feature: Choose a candidate for interview from the assistant, after a preview (AIV-P1-247)', () => {
  const reason = 'Strongest backed evidence on LLM evaluation';
  const input = { jobId: JOB, candidateId: SARA, reason };

  // SAFETY: mutation check: the preview called chooseForInterview -> this test failed
  it('Scenario: The first call previews and changes nothing', async () => {
    const result = await choose(input);
    expect(text(result)).toBe(
      ['This moves Sara Al Qahtani to Round 1.', `Reason: ${reason}`, NOTHING_CHANGES].join('\n'),
    );
    expect(confirmationOf(result)).toBeDefined();
    expect(intake.chooseForInterview).not.toHaveBeenCalled();
    expect(interviews.scheduleInterview).not.toHaveBeenCalled();
  });

  it('Scenario: The confirm call chooses her, and nobody else changes', async () => {
    const preview = await choose(input);
    const done = await choose({ ...input, confirmationId: confirmationOf(preview) });
    expect(intake.chooseForInterview).toHaveBeenCalledOnce();
    expect(intake.chooseForInterview).toHaveBeenCalledWith(
      expect.anything(),
      { jobId: JOB, applicationIds: [SARA_APP], reason },
      { connector: { client: 'Claude', tool: 'choose_for_interview' } },
    );
    expect(text(done)).toContain('Sara Al Qahtani is chosen for interview: Round 1.');
    expect(text(done)).toContain(`${ORIGIN}/app/interviews/${INTERVIEW}`);
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  it('Scenario: With a time, the clash check comes first, and a clash rolls the choice back', async () => {
    interviews.checkSchedule.mockResolvedValue({ clashAt: new Date('2026-12-08T06:30:00Z') });
    interviews.scheduleInterview.mockImplementation(async (_c: object, args: { keepClash: boolean }) => {
      if (!args.keepClash) return { status: 'clash', clashAt: new Date('2026-12-08T06:30:00Z') };
      writes.push('scheduled');
      return { status: 'scheduled' };
    });
    const timed = { ...input, startsAt: AT, interviewerId: RAMI };
    const preview = await choose(timed);
    expect(interviews.checkSchedule).toHaveBeenCalledWith(
      expect.anything(),
      { jobId: JOB },
      { scheduledAt: new Date(AT), interviewerUserId: RAMI },
    );
    expect(text(preview)).toContain('Tue 8 Dec 2026, 10:00 Gulf Standard Time, with Rami Panel');
    expect(text(preview)).toContain(CLASH);
    // The clash is thrown inside the choice's transaction, before its audit entry: everything rolls back.
    const refused = await choose({ ...timed, confirmationId: confirmationOf(preview) });
    expect(text(refused)).toBe(CLASH);
    expect(writes).not.toContain('stage_changed');

    const kept = await choose({ ...timed, keepClash: true });
    await choose({ ...timed, keepClash: true, confirmationId: confirmationOf(kept) });
    expect(interviews.scheduleInterview).toHaveBeenLastCalledWith(expect.anything(), {
      interviewId: INTERVIEW,
      scheduledAt: new Date(AT),
      interviewerUserId: RAMI,
      keepClash: true,
    });
    expect(writes.slice(-2)).toEqual(['scheduled', 'stage_changed']);
  });

  // SAFETY: mutation check: mcpWriteTool skipped useConfirmation -> the "another candidate's id" row failed
  it.each([
    ["another candidate's id", { candidateId: ARJUN }],
    ['a different reason', { reason: 'Another reason' }],
  ])('Scenario Outline: A confirmation that does not match changes nothing: %s', async (_fault, change) => {
    const preview = await choose(input);
    expect(text(await choose({ ...input, ...change, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(intake.chooseForInterview).not.toHaveBeenCalled();
  });

  it('Scenario Outline: A confirmation that does not match changes nothing: a confirmationId used once already', async () => {
    const preview = await choose(input);
    await choose({ ...input, confirmationId: confirmationOf(preview) });
    expect(text(await choose({ ...input, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(intake.chooseForInterview).toHaveBeenCalledOnce();
  });

  it.each([
    ['an empty reason', { reason: '  ' }, () => {}, 'Say why you are choosing this candidate.'],
    [
      'a job whose rubric is still a draft',
      {},
      () => jobs.listRubricVersions.mockResolvedValue([{ status: 'draft' }]),
      `Approve the scoring guide in Credalent first: ${ORIGIN}/app/jobs/${JOB}/rubric`,
    ],
    [
      'Sara already chosen for interview',
      {},
      () => intake.listApplicationsForJob.mockResolvedValue([sara('interview')]),
      'Sara Al Qahtani is already chosen for interview on this job.',
    ],
    [
      'a candidate the hiring owner did not advance',
      {},
      () => intake.listApplicationsForJob.mockResolvedValue([sara('not_advanced')]),
      'The hiring owner has already recorded a decision on Sara Al Qahtani for this job. It stays in the decision pack in Credalent.',
    ],
    [
      'a candidate who never applied to the job',
      {},
      () => intake.listApplicationsForJob.mockResolvedValue([]),
      'This candidate has not applied to this job.',
    ],
  ])('Scenario Outline: Refusals in plain words: %s', async (_fault, change, given, message) => {
    given();
    const result = await choose({ ...input, ...change });
    expect(text(result)).toBe(message);
    expect(confirmationOf(result)).toBeUndefined();
    expect(intake.chooseForInterview).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: mcpTool's authorize call removed -> both rows failed
  it.each(['hiring_owner', 'interviewer'])(
    'Scenario Outline: Only admins and recruiters on the job may choose: %s',
    async (role) => {
      const preview = await choose(input);
      ctx.role = role;
      expect(text(await choose({ ...input, confirmationId: confirmationOf(preview) }))).toBe(REFUSED);
      expect(intake.chooseForInterview).not.toHaveBeenCalled();
    },
  );
});

describe('Feature: Send a candidate interview invitation from the assistant, after a preview (AIV-P1-248)', () => {
  const input = { interviewId: INTERVIEW };
  beforeEach(() => interviews.getInterview.mockResolvedValue(scheduled()));

  it('Scenario: The preview names the recipient role, time and meeting tool, never the address or link', async () => {
    const result = await invite(input);
    expect(text(result)).toBe(
      [
        'Send the Round 1 invitation to the candidate, Sara Al Qahtani, for Tue 8 Dec 2026, 10:00 Gulf Standard Time, ' +
          'with Rami Panel on Microsoft Teams. It is sent from you, with a link to ask Credalent to delete their data.',
        'Nothing is sent until you confirm.',
      ].join('\n'),
    );
    expect(confirmationOf(result)).toBeDefined();
    // SAFETY: mutation check: the slot's `interviewer` given as the user's email -> this test failed
    expect(JSON.stringify(result)).not.toMatch(/@example\.com|teams\.microsoft\.com/);
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  it('Scenario: The confirm sends one invitation through the existing send', async () => {
    const preview = await invite(input);
    await invite({ ...input, confirmationId: confirmationOf(preview) });
    expect(fake.queueEmail).toHaveBeenCalledOnce();
    expect(fake.queueEmail.mock.calls[0]?.[1]).toMatchObject({
      template: 'interview-invitation',
      to: 'sara.al.qahtani@example.com',
      sender: { name: 'Ayesha Perera' },
      data: { deleteUrl: 'https://credalent.example/l/delete/tok' },
    });
    expect(writes).toEqual(['email', 'interview.invitation_sent']);
    expect(fake.record).toHaveBeenLastCalledWith(expect.anything(), {
      action: 'interview.invitation_sent',
      subject: { type: 'interview', id: INTERVIEW },
      after: { via: 'connector', client: 'Claude', tool: 'send_interview_invitation' },
    });
    // The slot's unique index refuses a second invitation: the transaction rolls back and says so.
    fake.queueEmail.mockRejectedValueOnce(
      new DbQueryError('insert', { code: '23505', constraint_name: 'message_interview_invitation_key' }),
    );
    const again = await invite(input);
    expect(text(await invite({ ...input, confirmationId: confirmationOf(again) }))).toBe(
      'The invitation for this time was already sent.',
    );
  });

  // SAFETY: mutation check: `confirms` dropped the slot's time -> this test failed
  it('Scenario: An interview moved after the preview sends nothing', async () => {
    const preview = await invite(input);
    interviews.getInterview.mockResolvedValue(scheduled({ scheduledAt: new Date('2026-12-08T10:00:00Z') }));
    expect(text(await invite({ ...input, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: invitationFor's getNotifications check removed -> this test failed
  it('Scenario: Email off says so and links to Credalent', async () => {
    fake.outbound = false;
    const result = await invite(input);
    expect(text(result)).toBe(
      "Email is off in this workspace's environment, so Credalent cannot send the invitation. Share the time with the " +
        `candidate yourself. The interview is in Credalent: ${ORIGIN}/app/interviews/${INTERVIEW}`,
    );
    expect(confirmationOf(result)).toBeUndefined();
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the interview has no time yet',
      () => interviews.getInterview.mockResolvedValue(toSchedule()),
      "Set the interview's time first.",
    ],
    [
      'the candidate has no email address on record',
      () => fake.person.mockResolvedValue({ id: SARA, emails: [] }),
      'This candidate has no email address on record. Add one in Credalent.',
    ],
    [
      "the interview's time has passed",
      () => interviews.getInterview.mockResolvedValue(scheduled({ scheduledAt: new Date('2026-12-04T06:00:00Z') })),
      "This interview's time has passed. Set a new time first.",
    ],
  ])('Scenario Outline: Refusals in plain words: %s', async (_state, given, message) => {
    given();
    const result = await invite(input);
    expect(text(result)).toBe(message);
    expect(confirmationOf(result)).toBeUndefined();
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: mcpTool's authorize call removed -> both rows failed
  it.each(['hiring_owner', 'interviewer'])(
    'Scenario Outline: Only admins and recruiters on the job may send: %s',
    async (role) => {
      const preview = await invite(input);
      ctx.role = role;
      expect(text(await invite({ ...input, confirmationId: confirmationOf(preview) }))).toBe(REFUSED);
      expect(fake.queueEmail).not.toHaveBeenCalled();
    },
  );

  // SAFETY: mutation check: mcpTool annotated the span with the tool's result -> this test failed
  it('Scenario: Nothing personal in telemetry', async () => {
    interviews.getInterview.mockResolvedValue(scheduled({ meetingUrl: TEAMS }));
    const preview = await invite(input);
    await invite({ ...input, confirmationId: confirmationOf(preview) });
    expect(fake.queueEmail).toHaveBeenCalledOnce();
    const recorded = JSON.stringify([
      telemetry.annotateSpan.mock.calls,
      telemetry.log.info.mock.calls,
      telemetry.log.warn.mock.calls,
      telemetry.log.error.mock.calls,
    ]);
    expect(telemetry.annotateSpan).toHaveBeenCalledWith({ 'credalent.mcp.outcome': 'ok' });
    expect(recorded).not.toMatch(/@example\.com|teams\.microsoft\.com|Sara|Through to Round|l\/delete/i);
  });
});
