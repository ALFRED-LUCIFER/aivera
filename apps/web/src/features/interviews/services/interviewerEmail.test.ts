import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queueInterviewerEmail } from './interviewerEmail.ts';

// AIV-P2-091: what the interviewer's email carries. The template, its calendar file and the sealing are proven in
// modules/notifications; the send through ACS in tests/integration/src/notifications.test.ts. Synthetic cast.
const INTERVIEW = '0190d4a2-0000-7000-9000-000000000060';
const fake = vi.hoisted(() => ({ queueEmail: vi.fn(), outbound: true }));
vi.mock('@/server/interviews', () => ({
  getInterviews: () => ({
    getInterview: async () => ({
      id: INTERVIEW,
      jobId: 'j-ai',
      candidateId: 'c-sara',
      round: 2,
      roundName: 'Round 2, evidence defence',
      interviewerUserId: 'u-hassan',
      scheduledAt: new Date('2026-12-03T07:00:00Z'),
    }),
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({ getJob: async () => ({ id: 'j-ai', title: 'Senior AI Engineer' }) }),
}));
vi.mock('@/server/auth', () => ({
  getIdentity: () => ({
    getUser: async () => ({ displayName: 'Hassan Barakat', email: 'hassan.barakat@example.com' }),
  }),
}));
vi.mock('@/server/notifications', () => ({
  getNotifications: () =>
    fake.outbound ? { notifications: { queueEmail: fake.queueEmail }, origin: 'https://credalent.example' } : null,
  senderFor: async () => ({
    name: 'Ayesha Perera',
    shortName: 'Ayesha',
    email: 'ayesha.perera@example.com',
    workspace: 'Meridian Talent',
  }),
}));

const ctx = { tx: {}, workspaceId: 'w1', userId: 'u-ayesha', role: 'recruiter' } as never;
beforeEach(() => {
  vi.clearAllMocks();
  fake.outbound = true;
});

describe('queueInterviewerEmail', () => {
  it('Scenario: Confirming a time emails the interviewer: the job, round, time and scorecard link, never the candidate', async () => {
    await queueInterviewerEmail(ctx, INTERVIEW);
    expect(fake.queueEmail).toHaveBeenCalledOnce();
    const [, email] = fake.queueEmail.mock.calls[0] ?? [];
    expect(email.template).toBe('interview-scheduled');
    expect(email.to).toBe('hassan.barakat@example.com');
    expect(email.sender.email).toBe('ayesha.perera@example.com');
    // SAFETY: mutation check: added candidateId to the data -> this assertion failed
    expect(email.data).toEqual({
      interviewId: INTERVIEW,
      jobTitle: 'Senior AI Engineer',
      round: 2,
      roundName: 'Round 2, evidence defence',
      scheduledAt: new Date('2026-12-03T07:00:00Z'),
      bookedAt: expect.any(Date),
      link: `https://credalent.example/app/interviews/${INTERVIEW}`,
      sequence: 0,
    });
  });

  it('queues nothing where sending is off', async () => {
    fake.outbound = false;
    await queueInterviewerEmail(ctx, INTERVIEW);
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });
});
