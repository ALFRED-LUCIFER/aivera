import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@credalent/db';
import type { CandidateAccountsContract } from '../contracts/index.ts';
import { CvNotAccepted, submitApplication, type ApplyForm, type ApplyPorts } from './applyToJob.ts';

// AIV-P3-008: the order of the writes and who they are for, over fakes. The real rows, the one transaction and
// row-level security are in tests/integration/src/apply.test.ts. Synthetic cast only.
const WS = '0190d4a2-0000-7000-8000-000000000001';
const JOB = '0190d4a2-0000-7000-8000-000000001031';
const ACCOUNT = '0190d4a2-0000-7000-8000-00000000c501';
const PERSON = '0190d4a2-0000-7000-8000-00000000b001';
const APPLICATION = '0190d4a2-0000-7000-8000-00000000d001';
const KEY = '0190d4a2-0000-7000-8000-00000000a901';
const FILE = '0190d4a2-0000-7000-8000-00000000f001';
const ctx = { workspaceId: WS, tx: { tag: 'tx' } as unknown as Tx };
const form: ApplyForm = {
  applyKey: KEY,
  fullName: 'Sara Al Qahtani',
  email: 'typed.by.anyone@example.com',
  location: '',
  cvFileId: FILE,
  links: ['https://github.com/example/llm-eval-harness'],
};
const signedIn = { accountId: ACCOUNT, verifiedEmail: 'sara.alqahtani@example.com' };

function setup(ownCv = true) {
  const calls: string[] = [];
  const receive = vi.fn(async () => {
    calls.push('application');
    return { applicationId: APPLICATION, personId: PERSON };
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
  const ports: ApplyPorts<typeof ctx> = {
    site: { inWorkspace: async (_ws, work) => work(ctx, { synthetic: true }) },
    intake: { receiveCareersApplication: receive },
    accountsIn,
    isOwnCleanCv: async () => ownCv,
    audit: { record },
  };
  return { ports, calls, receive, recordConsent, linkToWorkspace, accountsIn, record };
}

describe('submitApplication', () => {
  it('Scenario: A signed-in application: the application, the consent, the link, then the audit entry last, in one transaction', async () => {
    const { ports, calls, receive, recordConsent, linkToWorkspace, accountsIn, record } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, form, signedIn);
    expect(calls).toEqual(['application', 'consent', 'link', 'audit']);
    // The candidate-accounts module runs on the workspace transaction itself, not a second one.
    expect(accountsIn).toHaveBeenCalledWith(ctx.tx);
    expect(receive).toHaveBeenCalledWith(ctx, {
      jobId: JOB,
      applyKey: KEY,
      applicantConsented: true,
      applicant: {
        displayName: 'Sara Al Qahtani',
        // The identity provider's verified email, never the typed one.
        email: 'sara.alqahtani@example.com',
        location: null,
        synthetic: true,
        emailVerified: true,
      },
      fileIds: [FILE],
      links: ['https://github.com/example/llm-eval-harness'],
    });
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

  // SAFETY: mutation check: made the guest's applicant `emailVerified: true` -> this test failed (a typed email was offered for matching)
  it('Scenario: A guest applies: the typed email is unverified, so intake is told to match no one; no account, consent or link is touched', async () => {
    const { ports, calls, accountsIn, receive } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, form, null);
    expect(calls).toEqual(['application', 'audit']);
    expect(accountsIn).not.toHaveBeenCalled();
    expect(receive).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        applicant: expect.objectContaining({ email: 'typed.by.anyone@example.com', emailVerified: false }),
      }),
    );
  });

  // SAFETY: mutation check: removed the `if (signedIn)` guard so a guest also recorded consent -> this test failed
  it('a guest never records a consent or a link', async () => {
    const { ports, recordConsent, linkToWorkspace } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, form, null);
    expect([recordConsent.mock.calls, linkToWorkspace.mock.calls]).toEqual([[], []]);
  });

  // SAFETY: mutation check: removed the `throw new CvNotAccepted()` -> this test failed (the application was written)
  it("Scenario: A CV that did not pass the scan, or is not this form's, writes nothing", async () => {
    const { ports, receive, calls } = setup(false);
    await expect(submitApplication(ports, { workspaceId: WS, jobId: JOB }, form, signedIn)).rejects.toThrow(
      CvNotAccepted,
    );
    expect([receive.mock.calls, calls]).toEqual([[], []]);
  });

  it('Scenario: Evidence is optional: no CV and no links sends the name and email alone', async () => {
    const { ports, receive } = setup();
    await submitApplication(ports, { workspaceId: WS, jobId: JOB }, { ...form, cvFileId: null, links: [] }, null);
    expect(receive).toHaveBeenCalledWith(ctx, expect.objectContaining({ fileIds: [], links: [] }));
  });

  it('Scenario: Applying twice: the refusal leaves before consent, link or audit are written', async () => {
    const { ports, calls, receive } = setup();
    receive.mockRejectedValueOnce(new Error('already_applied'));
    await expect(submitApplication(ports, { workspaceId: WS, jobId: JOB }, form, signedIn)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
