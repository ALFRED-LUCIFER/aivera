import type { Tx } from '@credalent/db';
import type { CandidateAccountsContract } from '../contracts/index.ts';

// The candidate site's "Send application" (AIV-P3-008): what one apply form does, in one workspace transaction. It lives
// here because it joins this module's consent and link to other modules' application: the other modules' calls come in as
// ports (structural, so this module needs no package edge to them) and the app wires them.

/** The consent text's version, stored with the consent; bump it when `candidate.apply.consent` changes. */
export const CONSENT_TEXT_VERSION = 'apply-to-job-v1';

/** The CV the form named is not a clean CV this form uploaded: it was refused by the scan, or is not this form's. */
export class CvNotAccepted extends Error {
  constructor() {
    super('cv_not_accepted');
    this.name = 'CvNotAccepted';
  }
}

type Scoped = { tx: Tx; workspaceId: string };

export type ApplyPorts<C extends Scoped> = {
  /** The workspaces composition's `createCandidateSite().inWorkspace`. */
  site: {
    inWorkspace<T>(workspaceId: string, work: (ctx: C, workspace: { synthetic: boolean }) => Promise<T>): Promise<T>;
  };
  /** The intake contract's `receiveCareersApplication`. */
  intake: {
    receiveCareersApplication(
      ctx: C,
      input: {
        jobId: string;
        applyKey: string;
        applicantConsented: true;
        applicant: {
          displayName: string;
          email: string;
          location: string | null;
          synthetic: boolean;
          emailVerified: boolean;
        };
        fileIds: string[];
        links: string[];
      },
    ): Promise<{ applicationId: string; personId: string }>;
  };
  /** This module over the workspace transaction (`candidateAccountsIn`). */
  accountsIn: (tx: Tx) => CandidateAccountsContract;
  /** True only for this form's own clean CV (the files composition's `createApplyUploads().cleanCvHash`). */
  isOwnCleanCv: (ctx: C, applyKey: string, fileId: string) => Promise<boolean>;
  /** The audit contract's `record`. */
  audit: {
    record(
      scope: { tx: Tx; workspaceId: string; actor: { type: 'candidate'; id: string } },
      entry: {
        action: 'application.received';
        subject: { type: 'application'; id: string };
        after: { jobId: string; source: 'careers_page' };
      },
    ): Promise<unknown>;
  };
};

/** What the form sent, validated by the caller (AGENTS.md 3.7); the workspace and job are the server's. */
export type ApplyForm = {
  applyKey: string;
  fullName: string;
  /** What was typed: used only for a guest. A signed-in candidate's is `signedIn.verifiedEmail`. */
  email: string;
  location: string;
  cvFileId: string | null;
  /** The links filled in. */
  links: string[];
};

/** The candidate session's account and the identity provider's verified email for it; null for a guest. */
export type SignedIn = { accountId: string; verifiedEmail: string } | null;

/**
 * Sends one application, in one workspace transaction: the person and application with source "Careers page" and the
 * `ApplicationReceived.v1` outbox event (intake), then for a signed-in candidate the consent and the consented
 * workspace link, then the audit entry last (AGENTS.md 3.6). Nothing commits unless all of it does. The workspace gets
 * what the form sent and the candidate's record id as audit actor, never the account id or profile.
 *
 * A guest's typed email proves nothing, so a guest is a new, unmatched person (intake's `emailVerified: false`): never
 * joined or merged with an existing record, and told nothing about one. A signed-in candidate's email is the verified
 * one, never the typed one, because the account is linked to the record that email finds.
 * Throws `CvNotAccepted` and intake's `IntakeError` (`already_applied`, `job_not_found`), writing nothing.
 */
export async function submitApplication<C extends Scoped>(
  ports: ApplyPorts<C>,
  target: { workspaceId: string; jobId: string },
  form: ApplyForm,
  signedIn: SignedIn,
): Promise<{ applicationId: string; personId: string }> {
  const { workspaceId, jobId } = target;
  return ports.site.inWorkspace(workspaceId, async (ctx, workspace) => {
    if (form.cvFileId && !(await ports.isOwnCleanCv(ctx, form.applyKey, form.cvFileId))) throw new CvNotAccepted();
    const { applicationId, personId } = await ports.intake.receiveCareersApplication(ctx, {
      jobId,
      applyKey: form.applyKey,
      applicantConsented: true,
      applicant: {
        displayName: form.fullName,
        email: signedIn ? signedIn.verifiedEmail : form.email,
        location: form.location || null,
        // Synthetic exactly when the workspace is (AGENTS.md 1.1).
        synthetic: workspace.synthetic,
        emailVerified: signedIn !== null,
      },
      fileIds: form.cvFileId ? [form.cvFileId] : [],
      links: form.links,
    });
    if (signedIn) {
      const accounts = ports.accountsIn(ctx.tx);
      await accounts.withAccount(signedIn.accountId, async (account) => {
        const consent = await accounts.recordConsent(account, {
          purpose: 'apply_to_job',
          workspaceId,
          jobId,
          textVersion: CONSENT_TEXT_VERSION,
        });
        // The workspace and the candidate record are the results of this request's own writes, never client input.
        await accounts.linkToWorkspace(account, {
          consentId: consent.id,
          workspaceId,
          workspaceCandidateId: personId,
          reason: 'applied',
        });
      });
    }
    await ports.audit.record(
      { tx: ctx.tx, workspaceId, actor: { type: 'candidate', id: personId } },
      {
        action: 'application.received',
        subject: { type: 'application', id: applicationId },
        after: { jobId, source: 'careers_page' },
      },
    );
    return { applicationId, personId };
  });
}
