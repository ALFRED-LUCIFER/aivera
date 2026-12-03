import type { CandidateAccountsContract } from '@credalent/candidate-accounts';
import { IntakeError } from '@credalent/intake';
import type { WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import type { ApplyInput } from '../domain/apply.ts';
import { CvNotAccepted, submitApplication, type SubmitPorts } from './submitApplication.ts';

// AIV-P3-008: the order of the writes and who they are for, over fakes. The real rows, the one transaction and
// row-level security are in tests/integration/src/apply.test.ts. Synthetic cast only.
const WS = '0190d4a2-0000-7000-8000-000000000001';
const JOB = '0190d4a2-0000-7000-8000-000000001031';
const ACCOUNT = '0190d4a2-0000-7000-8000-00000000c501';
const PERSON = '0190d4a2-0000-7000-8000-00000000b001';
const APPLICATION = '0190d4a2-0000-7000-8000-00000000d001';
const KEY = '0190d4a2-0000-7000-8000-00000000a901';
const FILE = '0190d4a2-0000-7000-8000-00000000f001';
const ctx = {
  workspaceId: WS,
  userId: 'site',
  role: 'recruiter',
  status: 'active',
  tx: { tag: 'tx' },
} as unknown as WorkspaceContext;
const input: ApplyInput = {
  slug: 'senior-ai-engineer-3f9a1c0b2d4e',
  applyKey: KEY,
  fullName: 'Sara Al Qahtani',
  email: 'sara.alqahtani@example.com',
  location: '',
  cvFileId: FILE,
  workLinks: ['https://github.com/example/llm-eval-harness', ''],
  consent: true,
};

function setup(cvHash: string | null = 'a'.repeat(64)) {
  const calls: string[] = [];
  const receive = vi.fn(async () => {
    calls.push('application');
    return { applicationId: APPLICATION, personId: PERSON, sourceId: 's', created: true };
  });
  const recordConsent = vi.fn(async () => {
    calls.push('consent');
    return { id: 'consent-1' };
  });
  const linkToWorkspace = vi.fn(async () => void calls.push('link'));
  const withAccount = vi.fn(async (_id: string, work: (c: unknown) => Promise<unknown>) =>
    work({ accountId: ACCOUNT }),
  );
  const accountsIn = vi.fn(
    () => ({ withAccount, recordConsent, linkToWorkspace }) as unknown as CandidateAccountsContract,
  );
  const record = vi.fn(async () => void calls.push('audit'));
  const ports: SubmitPorts = {
    site: { inWorkspace: async (_ws, work) => work(ctx, { synthetic: true }) },
    intake: { receiveCareersApplication: receive },
    accountsIn,
    cleanCvHash: async () => cvHash,
    audit: { record },
  };
  return { ports, calls, receive, recordConsent, linkToWorkspace, accountsIn, record, withAccount };
}

describe('submitApplication', () => {
  it('Scenario: A signed-in application: the application, the consent, the link, then the audit entry last, in one transaction', async () => {
    const { ports, calls, receive, recordConsent, linkToWorkspace, accountsIn, record } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, input, ACCOUNT);
    expect(calls).toEqual(['application', 'consent', 'link', 'audit']);
    // The candidate-accounts module runs on the workspace transaction itself, not a second one.
    expect(accountsIn).toHaveBeenCalledWith(ctx.tx);
    expect(receive).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        jobId: JOB,
        fileIds: [FILE],
        links: ['https://github.com/example/llm-eval-harness'],
        applicantConsented: true,
        person: expect.objectContaining({
          displayName: 'Sara Al Qahtani',
          synthetic: true,
          identifiers: [
            { type: 'email', value: 'sara.alqahtani@example.com' },
            { type: 'cv_hash', value: 'a'.repeat(64) },
          ],
        }),
      }),
    );
    expect(recordConsent).toHaveBeenCalledWith(expect.anything(), {
      purpose: 'apply_to_job',
      workspaceId: WS,
      jobId: JOB,
      textVersion: 'apply-to-job-v1',
    });
    expect(linkToWorkspace).toHaveBeenCalledWith(expect.anything(), {
      consentId: 'consent-1',
      workspaceId: WS,
      workspaceCandidateId: PERSON,
      reason: 'applied',
    });
    // SAFETY: the workspace's records name the candidate by their record there, never by the account id.
    expect(JSON.stringify([receive.mock.calls, record.mock.calls])).not.toContain(ACCOUNT);
    expect(record).toHaveBeenCalledWith(
      { tx: ctx.tx, workspaceId: WS, actor: { type: 'candidate', id: PERSON } },
      {
        action: 'application.received',
        subject: { type: 'application', id: APPLICATION },
        after: { jobId: JOB, source: 'careers_page' },
      },
    );
  });

  // SAFETY: mutation check: removed the `if (accountId)` guard so a guest also recorded consent -> this test failed (consent and link written for a guest)
  it('Scenario: A guest applies: no account, consent row or link is touched', async () => {
    const { ports, calls, accountsIn } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, input, null);
    expect(calls).toEqual(['application', 'audit']);
    expect(accountsIn).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed the `throw new CvNotAccepted()` -> this test failed (the application was written with no CV)
  it("Scenario: A CV that did not pass the scan, or is not this form's, writes nothing", async () => {
    const { ports, receive, calls } = setup(null);
    await expect(submitApplication(ports, { workspaceId: WS, jobId: JOB }, input, ACCOUNT)).rejects.toThrow(
      CvNotAccepted,
    );
    expect(receive).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('Scenario: Evidence is optional: no CV and no links sends the name and email alone', async () => {
    const { ports, receive } = setup();
    await submitApplication(
      ports,
      { workspaceId: WS, jobId: JOB },
      { ...input, cvFileId: null, workLinks: ['', ''] },
      null,
    );
    expect(receive).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        fileIds: [],
        links: [],
        person: expect.objectContaining({ identifiers: [{ type: 'email', value: input.email }] }),
      }),
    );
  });

  it('Scenario: Applying twice: the refusal leaves before consent, link or audit are written', async () => {
    const { ports, calls, receive } = setup();
    receive.mockRejectedValueOnce(new IntakeError('already_applied'));
    await expect(submitApplication(ports, { workspaceId: WS, jobId: JOB }, input, ACCOUNT)).rejects.toThrow(
      IntakeError,
    );
    expect(calls).toEqual([]);
  });
});
