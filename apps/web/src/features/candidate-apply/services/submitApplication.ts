import type { AuditContract } from '@credalent/audit';
import type { CandidateAccountsContract } from '@credalent/candidate-accounts';
import type { Tx } from '@credalent/db';
import type { IntakeContract } from '@credalent/intake';
import type { CandidateSite, WorkspaceContext } from '@credalent/workspaces';
import { CONSENT_TEXT_VERSION, filledLinks, type ApplyInput } from '../domain/apply.ts';

/** The CV the form named is not a clean CV this form uploaded: it was refused by the scan, or is not this form's. */
export class CvNotAccepted extends Error {
  constructor() {
    super('cv_not_accepted');
    this.name = 'CvNotAccepted';
  }
}

export type SubmitPorts = {
  site: CandidateSite;
  intake: Pick<IntakeContract, 'receiveCareersApplication'>;
  /** The candidate-accounts module over the workspace transaction (`candidateAccountsIn`). */
  accountsIn: (tx: Tx) => CandidateAccountsContract;
  /** The hash of this form's own clean CV, or null (the files module's `cleanCvHash`, as this form's uploader). */
  cleanCvHash: (ctx: WorkspaceContext, applyKey: string, fileId: string) => Promise<string | null>;
  audit: Pick<AuditContract, 'record'>;
};

/** The server's view of the job the form is for; never from the browser. */
export type SubmitTarget = { workspaceId: string; jobId: string };

/**
 * Sends one application (AIV-P3-008), in one workspace transaction: the person and application with source "Careers page"
 * and the outbox event (intake), then, for a signed-in candidate (`accountId` from the candidate session only), the consent
 * and the consented workspace link (candidate-accounts), then the audit entry last (AGENTS.md 3.6). Nothing commits unless
 * all of it does. The workspace gets what the form sent and the candidate's record id as audit actor; never the account id
 * or profile. Throws `CvNotAccepted` and intake's `IntakeError` (`already_applied`, `job_not_found`), writing nothing.
 */
export async function submitApplication(
  ports: SubmitPorts,
  target: SubmitTarget,
  input: ApplyInput,
  accountId: string | null,
): Promise<void> {
  const { workspaceId, jobId } = target;
  await ports.site.inWorkspace(workspaceId, async (ctx, workspace) => {
    const cvHash = input.cvFileId ? await ports.cleanCvHash(ctx, input.applyKey, input.cvFileId) : null;
    if (input.cvFileId && !cvHash) throw new CvNotAccepted();
    const { applicationId, personId } = await ports.intake.receiveCareersApplication(ctx, {
      jobId,
      person: {
        displayName: input.fullName,
        identifiers: [
          { type: 'email', value: input.email },
          ...(cvHash ? [{ type: 'cv_hash' as const, value: cvHash }] : []),
        ],
        location: input.location || null,
        // Synthetic exactly when the workspace is (AGENTS.md 1.1).
        synthetic: workspace.synthetic,
      },
      fileIds: input.cvFileId ? [input.cvFileId] : [],
      links: filledLinks(input.workLinks),
      applicantConsented: true,
    });
    if (accountId) {
      const accounts = ports.accountsIn(ctx.tx);
      await accounts.withAccount(accountId, async (account) => {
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
  });
}
