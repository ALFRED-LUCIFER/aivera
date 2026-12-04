import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { IntakeError } from '../domain/application.ts';
import type { Application } from '../domain/application.ts';
import { applicationUseCases, type IntakeStore, type Ports, type ReceiveBatchInput } from './applications.ts';

// AIV-P1-086: listApplicationsForJob over faked ports. With the real modules the jobs module's row-level security
// already hides an ungranted job (tests/integration/src/intake.test.ts), and every role that can see a job also holds
// candidate.view, so intake's own authorize can only be shown to matter here. Synthetic cast and opaque ids only.
const JOB = { jobId: '0190d4a2-0000-7000-9000-000000001031', clientId: null };
const ctx = { workspaceId: 'w1', role: 'hiring_owner', tx: {} } as WorkspaceContext;
const at = new Date('2026-11-14T08:00:00.000Z');

function setup(authorize: Ports['authorize']) {
  const listForJob = vi.fn<IntakeStore['listForJob']>(async () => [
    { applicationId: 'a2', personId: 'p2', stage: 'new', receivedAt: at, source: 'email' },
    { applicationId: 'a1', personId: 'p1', stage: 'new', receivedAt: at, source: 'linkedin' },
  ]);
  const displayNames = vi.fn<Ports['displayNames']>(async () => [
    { id: 'p1', displayName: 'Sara Al Qahtani', emails: [] },
  ]);
  const useCases = applicationUseCases({
    storeFor: () => ({ listForJob }) as unknown as IntakeStore,
    publishApplicationReceived: vi.fn(),
    authorize,
    auditBatchConfirmed: vi.fn(),
    auditStageChanged: vi.fn(),
    findOrCreatePerson: vi.fn(),
    createUnverifiedPerson: vi.fn(),
    findPerson: vi.fn(),
    jobSummary: vi.fn(),
    clientNames: vi.fn(),
    displayNames,
    jobResource: async () => JOB,
    isSyntheticWorkspace: async () => false,
    newId: () => 'id',
    now: () => at,
  });
  return { useCases, listForJob, displayNames };
}

describe('listApplicationsForJob', () => {
  // SAFETY: mutation check: removed authorize(ctx, 'candidate.view', job) from listApplicationsForJob -> this test failed (resolved with both rows, names read)
  it('a refused candidate.view on the job reads no application and no name', async () => {
    const { useCases, listForJob, displayNames } = setup(async () => {
      throw new ForbiddenError();
    });
    await expect(useCases.listApplicationsForJob(ctx, JOB.jobId)).rejects.toThrow(ForbiddenError);
    expect(listForJob).not.toHaveBeenCalled();
    expect(displayNames).not.toHaveBeenCalled();
  });

  it("asks the names read for that job's applicants only, and keeps a person with no name as null", async () => {
    const authorize = vi.fn<Ports['authorize']>(async () => undefined);
    const { useCases, displayNames } = setup(authorize);
    expect(await useCases.listApplicationsForJob(ctx, JOB.jobId)).toEqual([
      { applicationId: 'a2', personId: 'p2', displayName: null, stage: 'new', receivedAt: at, source: 'email' },
      {
        applicationId: 'a1',
        personId: 'p1',
        displayName: 'Sara Al Qahtani',
        stage: 'new',
        receivedAt: at,
        source: 'linkedin',
      },
    ]);
    expect(authorize).toHaveBeenCalledWith(ctx, 'candidate.view', JOB);
    expect(displayNames).toHaveBeenCalledWith(ctx.tx, 'w1', ['p2', 'p1']);
  });
});

// AIV-P1-104: the batch command over faked ports; the stored rows, RLS and audit are in tests/integration/src/intake.test.ts.
describe('receiveBatch', () => {
  const calls: string[] = [];
  const insertBatch = vi.fn<IntakeStore['insertBatch']>(async () => {
    calls.push('batch');
    return true;
  });
  const batchCtx = { workspaceId: 'w1', userId: 'u1', role: 'recruiter', tx: {} } as WorkspaceContext;
  const input: ReceiveBatchInput = {
    jobId: JOB.jobId,
    rightToProcessConfirmed: true,
    wordingKey: 'import.rightToProcess.v1',
    arrivals: [1, 2, 3].map((n) => ({
      person: { displayName: 'Unnamed applicant', synthetic: true, identifiers: [{ type: 'cv_hash', value: `${n}` }] },
      source: 'linkedin',
      fileIds: [],
    })),
  };
  const setupBatch = () => {
    calls.length = 0;
    const auditBatchConfirmed = vi.fn<Ports['auditBatchConfirmed']>(async () => void calls.push('audit'));
    const useCases = applicationUseCases({
      storeFor: () =>
        ({
          insertBatch,
          insertOrGetApplication: async (a: { id: string }) => a,
          insertSource: async () => void calls.push('source'),
        }) as unknown as IntakeStore,
      publishApplicationReceived: vi.fn(async () => void calls.push('outbox')),
      authorize: async () => undefined,
      auditBatchConfirmed,
      auditStageChanged: vi.fn(),
      findOrCreatePerson: async () => ({ personId: 'p' }),
      createUnverifiedPerson: vi.fn(),
      findPerson: vi.fn(),
      jobSummary: vi.fn(),
      clientNames: vi.fn(),
      displayNames: vi.fn(),
      jobResource: async () => JOB,
      isSyntheticWorkspace: async () => false,
      newId: () => `id${calls.length}`,
      now: () => at,
    });
    return { useCases, auditBatchConfirmed };
  };

  it('records one batch for the people, receives each under it, and audits last with the version and count', async () => {
    const { useCases, auditBatchConfirmed } = setupBatch();
    const { applications } = await useCases.receiveBatch(batchCtx, input);
    expect(applications).toHaveLength(3);
    expect(calls).toEqual(['batch', ...[1, 2, 3].flatMap(() => ['source', 'outbox']), 'audit']);
    expect(auditBatchConfirmed).toHaveBeenCalledWith(
      batchCtx,
      expect.objectContaining({
        jobId: JOB.jobId,
        confirmedBy: 'u1',
        wordingVersion: 'v1',
        cvs: 3,
        confirmedAt: at,
      }),
      // Every arrival here is the same person, so three CVs are one person.
      1,
    );
  });

  // SAFETY: mutation check: removed the rightToProcessConfirmed check from receiveBatch -> this test failed (a batch and three applications were written)
  it.each([false, undefined, 'true'])('refuses confirmation %s, writing nothing', async (value) => {
    const { useCases } = setupBatch();
    await expect(
      useCases.receiveBatch(batchCtx, { ...input, rightToProcessConfirmed: value as never }),
    ).rejects.toMatchObject({ code: 'confirmation_required' });
    expect(calls).toEqual([]);
  });

  // AIV-P1-102: a second confirm of the same save finds its batch recorded and adds nobody.
  it('a batch id already recorded is refused before anyone is received or audited', async () => {
    const { useCases, auditBatchConfirmed } = setupBatch();
    insertBatch.mockResolvedValueOnce(false);
    await expect(useCases.receiveBatch(batchCtx, { ...input, batchId: 'b1' })).rejects.toMatchObject({
      code: 'batch_already_added',
    });
    expect(insertBatch).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b1' }));
    expect(calls).toEqual([]);
    expect(auditBatchConfirmed).not.toHaveBeenCalled();
  });

  it('reads the version from the key, and refuses a key that is not a confirmation wording', async () => {
    const { useCases, auditBatchConfirmed } = setupBatch();
    await useCases.receiveBatch(batchCtx, { ...input, wordingKey: 'import.rightToProcess.v2' });
    expect(auditBatchConfirmed).toHaveBeenCalledWith(batchCtx, expect.objectContaining({ wordingVersion: 'v2' }), 1);
    await expect(useCases.receiveBatch(batchCtx, { ...input, wordingKey: 'import.title' })).rejects.toThrow(
      IntakeError,
    );
  });
});

// AIV-P3-008: an application from the candidate site's apply form, over faked ports; the stored rows, the one
// transaction and RLS are in tests/integration/src/apply.test.ts.
describe('receiveCareersApplication', () => {
  const siteCtx = { workspaceId: 'w1', userId: 'site', role: 'recruiter', tx: {} } as WorkspaceContext;
  const KEY = '0190d4a2-0000-7000-8000-00000000a901';
  const guest = {
    jobId: JOB.jobId,
    applyKey: KEY,
    applicantConsented: true as const,
    applicant: { displayName: 'Sara Al Qahtani', email: 'sara@example.com', synthetic: true, emailVerified: false },
    links: ['https://github.com/example/llm-eval-harness'],
  };
  const verified = { ...guest, applicant: { ...guest.applicant, emailVerified: true } };
  // `existing`: the application the verified person already has (another id comes back); `careers`: it came from the careers page.
  const setupCareers = ({ existing = false, careers = false, keyUsed = false } = {}) => {
    const sources: unknown[] = [];
    const publish = vi.fn();
    const findOrCreatePerson = vi.fn(async () => ({ personId: 'matched' }));
    const createUnverifiedPerson = vi.fn(async () => ({ personId: 'new' }));
    const useCases = applicationUseCases({
      storeFor: () =>
        ({
          findSourceByApplyKey: async () => (keyUsed ? { id: 's' } : null),
          hasCareersSource: async () => careers,
          insertOrGetApplication: async (a: { id: string }) => (existing ? { ...a, id: 'earlier' } : a),
          insertSource: async (s: unknown) => void sources.push(s),
        }) as unknown as IntakeStore,
      publishApplicationReceived: publish,
      authorize: async () => undefined,
      auditBatchConfirmed: vi.fn(),
      auditStageChanged: vi.fn(),
      findOrCreatePerson,
      createUnverifiedPerson,
      findPerson: vi.fn(),
      jobSummary: vi.fn(),
      clientNames: vi.fn(),
      displayNames: vi.fn(),
      jobResource: async () => JOB,
      isSyntheticWorkspace: async () => false,
      newId: () => 'id',
      now: () => at,
    });
    return { useCases, sources, publish, findOrCreatePerson, createUnverifiedPerson };
  };

  it('Scenario: Sending an application: source "Careers page", carrying the applicant\'s consent, with the outbox event', async () => {
    const { useCases, sources, publish } = setupCareers();
    await useCases.receiveCareersApplication(siteCtx, guest);
    expect(sources).toEqual([
      expect.objectContaining({
        source: 'careers_page',
        applicantConsented: true,
        batchId: null,
        applyKey: KEY,
        cvHash: null,
      }),
    ]);
    expect(publish).toHaveBeenCalledOnce();
  });

  // SAFETY: mutation check: routed an unverified applicant through findOrCreatePerson -> this test failed (a guest was matched by the typed email)
  it('a guest is a new unmatched person: nothing is looked up by their email, so none can join or reveal a record', async () => {
    const { useCases, findOrCreatePerson, createUnverifiedPerson } = setupCareers();
    await useCases.receiveCareersApplication(siteCtx, guest);
    expect(findOrCreatePerson).not.toHaveBeenCalled();
    expect(createUnverifiedPerson).toHaveBeenCalledWith(siteCtx, guest.applicant);
  });

  it("a signed-in candidate's verified email is the one the person is found by", async () => {
    const { useCases, findOrCreatePerson, createUnverifiedPerson } = setupCareers();
    await useCases.receiveCareersApplication(siteCtx, verified);
    expect(createUnverifiedPerson).not.toHaveBeenCalled();
    expect(findOrCreatePerson).toHaveBeenCalledWith(siteCtx, {
      displayName: 'Sara Al Qahtani',
      identifiers: [{ type: 'email', value: 'sara@example.com' }],
      location: null,
      synthetic: true,
    });
  });

  // SAFETY: mutation check: removed the consent check from receiveCareersApplication -> this test failed (an arrival without consent was stored)
  it.each([false, undefined, 'true'])('refuses consent %s, writing nothing', async (value) => {
    const { useCases, sources, publish } = setupCareers();
    await expect(
      useCases.receiveCareersApplication(siteCtx, { ...guest, applicantConsented: value as never }),
    ).rejects.toMatchObject({ code: 'consent_required' });
    expect([sources, publish.mock.calls]).toEqual([[], []]);
  });

  // SAFETY: mutation check: removed the findSourceByApplyKey guard -> this test failed (the same form filed twice)
  it('Scenario: Sending the same form twice is one application: refused, with no person, source or event', async () => {
    const { useCases, sources, publish, createUnverifiedPerson } = setupCareers({ keyUsed: true });
    await expect(useCases.receiveCareersApplication(siteCtx, guest)).rejects.toMatchObject({ code: 'already_applied' });
    expect([sources, publish.mock.calls, createUnverifiedPerson.mock.calls]).toEqual([[], [], []]);
  });

  // SAFETY: mutation check: made hasCareersSource always true -> this test failed (a recruiter-sourced application read as applied)
  it('"Already applied" is raised only against an earlier careers-page arrival of the verified person, never a recruiter-sourced one', async () => {
    const earlier = setupCareers({ existing: true, careers: true });
    await expect(earlier.useCases.receiveCareersApplication(siteCtx, verified)).rejects.toMatchObject({
      code: 'already_applied',
    });
    expect([earlier.sources, earlier.publish.mock.calls]).toEqual([[], []]);
    // A recruiter added them to this job: they apply as the owner of the email and the arrival joins that application.
    const sourced = setupCareers({ existing: true, careers: false });
    await sourced.useCases.receiveCareersApplication(siteCtx, verified);
    expect(sourced.sources).toHaveLength(1);
  });

  it("a guest's arrival is never refused as already applied because of an email or CV: no such lookup exists", async () => {
    // Every earlier careers application, whoever it was, is invisible to a guest: the person is new, so the application is new.
    const { useCases, sources } = setupCareers({ careers: true });
    await useCases.receiveCareersApplication(siteCtx, guest);
    expect(sources).toHaveLength(1);
  });

  it("a recruiter-side arrival is not marked as the applicant's consent", async () => {
    const { useCases, sources } = setupCareers();
    await useCases.receiveApplication(siteCtx, {
      jobId: JOB.jobId,
      source: 'email',
      person: { displayName: 'Sara', synthetic: true, identifiers: [{ type: 'email', value: 'sara@example.com' }] },
    });
    expect(sources).toEqual([expect.objectContaining({ source: 'email', applicantConsented: false, applyKey: null })]);
  });
});

// AIV-P1-114: choosing for interview over faked ports; the stored rows, the rollback and RLS are in
// tests/integration/src/choose-for-interview.test.ts. Synthetic cast, opaque ids.
const OTHER_JOB = '0190d4a2-0000-7000-9000-000000001032';
const id = (n: number) => `0190d4a2-0000-7000-9000-00000000200${n}`;
const recruiter = { workspaceId: 'w1', userId: 'u1', role: 'recruiter', tx: {} } as WorkspaceContext;
const app = (n: number, stage: Application['stage'] = 'assessing', jobId = JOB.jobId): Application => ({
  id: id(n),
  workspaceId: 'w1',
  personId: `p${n}`,
  jobId,
  stage,
  receivedAt: at,
  submittedToClientAt: null,
});

function setupChoose(stored: Application[], authorize: Ports['authorize'] = async () => undefined) {
  const calls: string[] = [];
  const moveStage = vi.fn<IntakeStore['moveStage']>(async (_w, applicationId) => {
    calls.push(`stage:${applicationId}`);
    return true;
  });
  const createInterview = vi.fn(async (_ctx: WorkspaceContext, input: { applicationId: string }) => {
    calls.push(`interview:${input.applicationId}`);
    return { interviewId: `i-${input.applicationId}` };
  });
  const auditStageChanged = vi.fn<Ports['auditStageChanged']>(async (_ctx, change) => {
    calls.push(`audit:${change.applicationId}`);
  });
  const publishApplicationReceived = vi.fn();
  const useCases = applicationUseCases({
    storeFor: () =>
      ({
        findApplication: async (_w: string, applicationId: string) =>
          stored.find((a) => a.id === applicationId) ?? null,
        moveStage,
      }) as unknown as IntakeStore,
    publishApplicationReceived,
    authorize,
    auditBatchConfirmed: vi.fn(),
    auditStageChanged,
    interviews: { createInterview },
    findOrCreatePerson: vi.fn(),
    createUnverifiedPerson: vi.fn(),
    findPerson: vi.fn(),
    jobSummary: vi.fn(),
    clientNames: vi.fn(),
    displayNames: vi.fn(),
    jobResource: async (_ctx, jobId) => (jobId === JOB.jobId ? JOB : null),
    isSyntheticWorkspace: async () => false,
    newId: () => 'id',
    now: () => at,
  });
  return { useCases, calls, moveStage, createInterview, auditStageChanged, publishApplicationReceived };
}

describe('chooseForInterview', () => {
  it("moves each to interview with a plan's Round 1 interview, the member as interviewer, and audits last", async () => {
    const { useCases, calls, createInterview, auditStageChanged, publishApplicationReceived } = setupChoose([
      app(1),
      app(2, 'new'),
    ]);
    const result = await useCases.chooseForInterview(recruiter, {
      jobId: JOB.jobId,
      applicationIds: [id(1), id(2)],
      reason: '  First shortlist ',
    });
    expect(result).toEqual({
      chosen: [
        { applicationId: id(1), interviewId: `i-${id(1)}` },
        { applicationId: id(2), interviewId: `i-${id(2)}` },
      ],
      skipped: [],
    });
    expect(createInterview).toHaveBeenCalledWith(recruiter, {
      applicationId: id(1),
      round: 1,
      interviewerUserId: 'u1',
    });
    // SAFETY: mutation check: audited before createInterview -> this test failed (order)
    expect(calls).toEqual([
      `stage:${id(1)}`,
      `interview:${id(1)}`,
      `stage:${id(2)}`,
      `interview:${id(2)}`,
      `audit:${id(1)}`,
      `audit:${id(2)}`,
    ]);
    expect(auditStageChanged).toHaveBeenCalledWith(recruiter, {
      applicationId: id(1),
      jobId: JOB.jobId,
      from: 'assessing',
      to: 'interview',
      interviewId: `i-${id(1)}`,
      reason: 'First shortlist',
    });
    // Nobody is contacted: no outbox event leaves intake.
    expect(publishApplicationReceived).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed `application.stage === 'interview' ||` from the skip -> this test failed (a second interview for id(1))
  it('skips someone already chosen: no stage change, interview or audit for them', async () => {
    const { useCases, createInterview, auditStageChanged } = setupChoose([app(1, 'interview'), app(2)]);
    const result = await useCases.chooseForInterview(recruiter, {
      jobId: JOB.jobId,
      applicationIds: [id(1), id(2)],
      reason: 'First shortlist',
    });
    expect(result).toEqual({ chosen: [{ applicationId: id(2), interviewId: `i-${id(2)}` }], skipped: [id(1)] });
    expect(createInterview).toHaveBeenCalledTimes(1);
    expect(auditStageChanged).toHaveBeenCalledTimes(1);
  });

  // AIV-P2-012: a recorded decision is never reversed by a new choice for Round 1.
  // SAFETY: mutation check: chosenOrDecided returned `stage === 'interview'` only -> this test failed (id(1) and id(2) moved back to interview)
  it('skips someone the hiring owner put on the Round 2 shortlist or did not advance: their stage and decision stand', async () => {
    const { useCases, calls } = setupChoose([app(1, 'round2_shortlist'), app(2, 'not_advanced'), app(3)]);
    const result = await useCases.chooseForInterview(recruiter, {
      jobId: JOB.jobId,
      applicationIds: [id(1), id(2), id(3)],
      reason: 'First shortlist',
    });
    expect(result).toEqual({ chosen: [{ applicationId: id(3), interviewId: `i-${id(3)}` }], skipped: [id(1), id(2)] });
    expect(calls).toEqual([`stage:${id(3)}`, `interview:${id(3)}`, `audit:${id(3)}`]);
  });

  it('skips someone a concurrent choice moved first', async () => {
    const { useCases, moveStage, createInterview } = setupChoose([app(1)]);
    moveStage.mockResolvedValueOnce(false);
    const result = await useCases.chooseForInterview(recruiter, {
      jobId: JOB.jobId,
      applicationIds: [id(1)],
      reason: 'First shortlist',
    });
    expect(result).toEqual({ chosen: [], skipped: [id(1)] });
    expect(createInterview).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed the `application?.jobId !== job.jobId` check -> this test failed (resolved, id(2) moved)
  it('refuses the whole choice when one application is of another job, writing nothing', async () => {
    const { useCases, calls } = setupChoose([app(1), app(2, 'assessing', OTHER_JOB)]);
    await expect(
      useCases.chooseForInterview(recruiter, {
        jobId: JOB.jobId,
        applicationIds: [id(1), id(2)],
        reason: 'First shortlist',
      }),
    ).rejects.toMatchObject({ code: 'not_on_job', message: 'This candidate has not applied to this job' });
    expect(calls).toEqual([]);
  });

  it('refuses an unknown application and a job the member cannot see', async () => {
    const { useCases, calls } = setupChoose([app(1)]);
    await expect(
      useCases.chooseForInterview(recruiter, { jobId: JOB.jobId, applicationIds: [id(9)], reason: 'x' }),
    ).rejects.toMatchObject({ code: 'not_on_job' });
    await expect(
      useCases.chooseForInterview(recruiter, { jobId: OTHER_JOB, applicationIds: [id(1)], reason: 'x' }),
    ).rejects.toMatchObject({ code: 'job_not_found' });
    expect(calls).toEqual([]);
  });

  it.each(['', '   ', 'x'.repeat(501)])('refuses the reason %j, writing nothing', async (reason) => {
    const { useCases, calls } = setupChoose([app(1)]);
    await expect(
      useCases.chooseForInterview(recruiter, { jobId: JOB.jobId, applicationIds: [id(1)], reason }),
    ).rejects.toMatchObject({ code: 'reason_required', message: 'Give a reason for this choice' });
    expect(calls).toEqual([]);
  });

  // SAFETY: mutation check: removed authorize(ctx, 'interview.schedule', job) from chooseForInterview -> this test failed (resolved, id(1) moved)
  it('authorises interview.schedule on the job before anything is written', async () => {
    const authorize = vi.fn<Ports['authorize']>(async () => {
      throw new ForbiddenError();
    });
    const { useCases, calls } = setupChoose([app(1)], authorize);
    await expect(
      useCases.chooseForInterview(recruiter, { jobId: JOB.jobId, applicationIds: [id(1)], reason: 'x' }),
    ).rejects.toThrow(ForbiddenError);
    expect(authorize).toHaveBeenCalledWith(recruiter, 'interview.schedule', JOB);
    expect(calls).toEqual([]);
  });
});

// AIV-P1-023: Inbox bulk actions.
describe('moveFromInbox', () => {
  it('moves new applications to full assessment, audits each last, and contacts nobody', async () => {
    const { useCases, calls, auditStageChanged, publishApplicationReceived, createInterview } = setupChoose([
      app(1, 'new'),
      app(2, 'first_pass_done'),
    ]);
    const result = await useCases.moveFromInbox(recruiter, { applicationIds: [id(1), id(2)], to: 'assessing' });
    expect(result).toEqual({ moved: [id(1), id(2)], skipped: [] });
    expect(calls).toEqual([`stage:${id(1)}`, `stage:${id(2)}`, `audit:${id(1)}`, `audit:${id(2)}`]);
    expect(auditStageChanged).toHaveBeenCalledWith(recruiter, {
      applicationId: id(1),
      jobId: JOB.jobId,
      from: 'new',
      to: 'assessing',
      reason: 'Assess fully, from the Inbox',
    });
    expect(publishApplicationReceived).not.toHaveBeenCalled();
    expect(createInterview).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed `NOT_YET_ASSESSED.includes(application.stage) &&` -> this test failed (id(1) and id(2) moved)
  it('skips an application withdrawn or already out of the Inbox, and one a concurrent move took first', async () => {
    const { useCases, calls, moveStage } = setupChoose([
      app(1, 'withdrawn'),
      app(2, 'interview'),
      app(3, 'new'),
      app(4, 'first_pass_done'),
    ]);
    moveStage.mockImplementation(async (_w, applicationId) => {
      calls.push(`stage:${applicationId}`);
      return applicationId !== id(3);
    });
    const result = await useCases.moveFromInbox(recruiter, {
      applicationIds: [id(1), id(2), id(3), id(4)],
      to: 'in_pool',
    });
    expect(result).toEqual({
      moved: [id(4)],
      skipped: [
        { applicationId: id(1), reason: 'withdrawn' },
        { applicationId: id(2), reason: 'moved' },
        { applicationId: id(3), reason: 'moved' },
      ],
    });
    expect(calls).toEqual([`stage:${id(3)}`, `stage:${id(4)}`, `audit:${id(4)}`]);
  });

  // SAFETY: mutation check: removed the `authorize(ctx, 'application.triage', job)` loop -> this test failed (resolved, id(1) moved)
  it('refuses the whole move when the member may not triage the job (interviewers, hiring owners), writing nothing', async () => {
    const authorize = vi.fn<Ports['authorize']>(async () => {
      throw new ForbiddenError();
    });
    const { useCases, calls } = setupChoose([app(1, 'new')], authorize);
    await expect(useCases.moveFromInbox(recruiter, { applicationIds: [id(1)], to: 'assessing' })).rejects.toThrow(
      ForbiddenError,
    );
    expect(authorize).toHaveBeenCalledWith(recruiter, 'application.triage', JOB);
    expect(calls).toEqual([]);
  });

  it('refuses an unknown application and a job the member cannot see, writing nothing', async () => {
    const { useCases, calls } = setupChoose([app(1, 'new'), app(2, 'new', OTHER_JOB)]);
    await expect(
      useCases.moveFromInbox(recruiter, { applicationIds: [id(1), id(9)], to: 'assessing' }),
    ).rejects.toMatchObject({ code: 'application_not_found' });
    await expect(
      useCases.moveFromInbox(recruiter, { applicationIds: [id(1), id(2)], to: 'assessing' }),
    ).rejects.toMatchObject({ code: 'job_not_found' });
    expect(calls).toEqual([]);
  });
});

const hash = (n: number) => n.toString(16).padStart(64, '0');
// AIV-P1-102: the check before adding over faked ports; the real people, applications and RLS are in
// tests/integration/src/check-batch.test.ts. Synthetic cast, opaque ids.
describe('checkBatch', () => {
  const CLIENT = '0190d4a2-0000-7000-9000-00000000c001';
  const job = { jobId: JOB.jobId, clientId: CLIENT };
  const recruiterCtx = { workspaceId: 'w1', userId: 'u1', role: 'recruiter', tx: {} } as WorkspaceContext;
  const setupCheck = (authorize: Ports['authorize'] = async () => undefined) => {
    const people: Record<string, { id: string; displayName: string }> = {
      [hash(1)]: { id: 'anna', displayName: 'Anna Schmidt' },
      [hash(2)]: { id: 'unnamed', displayName: 'Unnamed applicant' },
    };
    const findPerson = vi.fn<Ports['findPerson']>(async (_ctx, i) => people[i.value] ?? null);
    const listForPeople = vi.fn<IntakeStore['listForPeople']>(async () => [
      { personId: 'anna', jobId: OTHER_JOB, submittedToClientAt: new Date('2026-11-03T10:00:00.000Z') },
      { personId: 'unnamed', jobId: JOB.jobId, submittedToClientAt: null },
    ]);
    const useCases = applicationUseCases({
      storeFor: () => ({ listForPeople }) as unknown as IntakeStore,
      publishApplicationReceived: vi.fn(),
      authorize,
      auditBatchConfirmed: vi.fn(),
      auditStageChanged: vi.fn(),
      findOrCreatePerson: vi.fn(),
      createUnverifiedPerson: vi.fn(),
      findPerson,
      jobSummary: async (_ctx, jobId) =>
        jobId === OTHER_JOB
          ? { title: 'Staff Backend Engineer', clientId: CLIENT }
          : { title: 'Here', clientId: CLIENT },
      clientNames: async () => new Map([[CLIENT, 'Falcon Pay']]),
      displayNames: vi.fn(),
      jobResource: async () => job,
      isSyntheticWorkspace: async () => false,
      newId: () => 'id',
      now: () => at,
    });
    return { useCases, findPerson, listForPeople };
  };

  it('says, per CV in order, who it already belongs to, where they are and when the client last saw them', async () => {
    const { useCases, findPerson } = setupCheck();
    expect(
      await useCases.checkBatch(recruiterCtx, { jobId: JOB.jobId, cvHashes: [hash(1), hash(2), hash(3), hash(1)] }),
    ).toEqual([
      {
        personId: 'anna',
        displayName: 'Anna Schmidt',
        onJob: false,
        alsoIn: ['Staff Backend Engineer'],
        submitted: { client: 'Falcon Pay', at: new Date('2026-11-03T10:00:00.000Z') },
      },
      { personId: 'unnamed', displayName: null, onJob: true, alsoIn: [], submitted: null },
      { personId: null, displayName: null, onJob: false, alsoIn: [], submitted: null },
      expect.objectContaining({ personId: 'anna' }),
    ]);
    // Each distinct CV is looked up once.
    expect(findPerson).toHaveBeenCalledTimes(3);
  });

  // SAFETY: mutation check: removed authorize(ctx, 'candidate.create') from checkBatch -> this test failed (people were looked up)
  it('a refused candidate.create looks nobody up', async () => {
    const { useCases, findPerson, listForPeople } = setupCheck(async () => {
      throw new ForbiddenError();
    });
    await expect(useCases.checkBatch(recruiterCtx, { jobId: JOB.jobId, cvHashes: [hash(1)] })).rejects.toThrow(
      ForbiddenError,
    );
    expect(findPerson).not.toHaveBeenCalled();
    expect(listForPeople).not.toHaveBeenCalled();
  });

  it('refuses a value that is not a CV hash, before looking anyone up', async () => {
    const { useCases, findPerson } = setupCheck();
    await expect(useCases.checkBatch(recruiterCtx, { jobId: JOB.jobId, cvHashes: ['cv.pdf'] })).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(findPerson).not.toHaveBeenCalled();
  });
});
