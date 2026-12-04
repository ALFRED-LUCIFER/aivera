'use server';

import { createAudit } from '@credalent/audit/composition';
import { candidateAccountsIn, CvNotAccepted, submitApplication } from '@credalent/candidate-accounts/composition';
import { FileError, type FileStatus } from '@credalent/files';
import { IntakeError } from '@credalent/intake';
import { log } from '@credalent/observability';
import { ForbiddenError, WorkspacePausedError } from '@credalent/workspaces';
import { unstable_rethrow } from 'next/navigation';
import { fileIdSchema, uploadRequestSchema, type RequestUploadResult } from '@/features/files/domain/files.ts';
import { getApplyReads, getApplyUploads, getCandidateSite } from '@/server/apply';
import { identityEmail } from '@/server/candidateAccounts';
import { getCandidateSessionUserId } from '@/server/candidateAuth';
import { getDb } from '@/server/db';
import { candidateSite } from '@/server/flags';
import { getIntake } from '@/server/intake';
import { publicEntry } from '@/server/publicEntry';
import { applyInput, filledLinks, type SendResult } from '../domain/apply.ts';
import { applyAllowed } from './limit.ts';

// The apply form's actions (AIV-P3-008). Guests may apply: no session is required, and the job is named by its public
// slug, never an id. A signed-in candidate's account comes from the candidate session only. Nothing about the
// candidate, their files or links reaches a log (AGENTS.md 1.2): error types only.
const failed = (area: string, error: unknown) =>
  log.warn({ area: 'apply', 'error.type': error instanceof Error ? error.name : 'unknown' }, area);

/** "Send application": one application, its consent and (signed in) workspace link in one transaction. */
export const sendApplication = publicEntry(
  "guests can apply: the open job is found by its public slug, the application is written in that job's workspace as the candidate site, and a signed-in candidate's account is the session user's own",
  async (input: unknown): Promise<SendResult> => {
    // Closed while the recruiter pilot runs, before any input is read (AIV-P2-094).
    candidateSite();
    if (!(await applyAllowed('write'))) return { ok: false, error: 'limited' };
    const parsed = applyInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'invalid' };
    try {
      const target = await getApplyReads().findApplyTarget(parsed.data.slug);
      if (!target) return { ok: false, error: 'gone' };
      // A signed-in candidate's email is the identity user's verified one, never the typed one (the account is linked to
      // the record that email finds); a guest's typed email proves nothing and matches no one (AIV-P3-008, ADR-009).
      const accountId = await getCandidateSessionUserId();
      const verified = accountId ? await identityEmail(accountId) : null;
      if (accountId && !verified) return { ok: false, error: 'failed' };
      const intake = getIntake();
      const uploads = getApplyUploads();
      await submitApplication(
        {
          site: getCandidateSite(),
          intake,
          accountsIn: (tx) => candidateAccountsIn(tx),
          isOwnCleanCv: async (ctx, applyKey, fileId) =>
            ((await uploads?.cleanCvHash({ tx: ctx.tx, workspaceId: ctx.workspaceId, userId: applyKey }, fileId)) ??
              null) !== null,
          audit: createAudit(getDb()),
        },
        target,
        { ...parsed.data, links: filledLinks(parsed.data.workLinks) },
        accountId && verified ? { accountId, verifiedEmail: verified } : null,
      );
      return { ok: true };
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof CvNotAccepted) return { ok: false, error: 'cvNotAccepted' };
      if (error instanceof IntakeError && error.code === 'already_applied')
        return { ok: false, error: 'alreadyApplied' };
      // A workspace that takes no new work reads as a job that is no longer open.
      if (error instanceof WorkspacePausedError || error instanceof ForbiddenError) return { ok: false, error: 'gone' };
      failed('application not sent', error);
      return { ok: false, error: 'failed' };
    }
  },
);

type Uploads = NonNullable<ReturnType<typeof getApplyUploads>>;
/** Runs `work` as this form's uploader, or null for a closed job, a bad key, a spent budget or no storage. */
async function asUploader<T>(
  slug: unknown,
  applyKey: unknown,
  work: (uploads: Uploads, u: Parameters<Uploads['getStatus']>[0]) => Promise<T>,
  kind: 'write' | 'step' = 'step',
): Promise<T | null> {
  const uploads = getApplyUploads();
  const key = applyInput.shape.applyKey.safeParse(applyKey);
  const where = applyInput.shape.slug.safeParse(slug);
  if (!uploads || !key.success || !where.success || !(await applyAllowed(kind))) return null;
  const target = await getApplyReads().findApplyTarget(where.data);
  return target ? uploads.inUploader(target.workspaceId, key.data, (u) => work(uploads, u)) : null;
}

/** Checks the limits and returns the SAS URL the browser PUTs the CV to (AIV-P0-016), as a `cv` file of this form's key. */
export const requestApplyUpload = publicEntry(
  "the open job's public slug and the form's own random key are the only credentials: it uploads only as that key, in that job's workspace",
  async (slug: unknown, applyKey: unknown, input: unknown): Promise<RequestUploadResult> => {
    // Closed while the recruiter pilot runs, before any input is read (AIV-P2-094).
    candidateSite();
    const request = uploadRequestSchema.safeParse(input);
    // Only a CV: the browser's `purpose` is checked, never trusted to choose another.
    if (!request.success || request.data.purpose !== 'cv') return { ok: false, error: 'failed' };
    const { purpose: _cv, ...file } = request.data;
    try {
      const ticket = await asUploader(slug, applyKey, (uploads, u) => uploads.requestUpload(u, file), 'write');
      return ticket ? { ok: true, fileId: ticket.fileId, uploadUrl: ticket.uploadUrl } : { ok: false, error: 'failed' };
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof FileError && (error.code === 'limits.cv' || error.code === 'too_many'))
        return { ok: false, error: error.code === 'too_many' ? 'tooMany' : error.code };
      failed('apply upload request failed', error);
      return { ok: false, error: 'failed' };
    }
  },
);

/** The browser finished its PUT: settled here where scanning is off (dev only), otherwise the scan's status so far. */
export const completeApplyUpload = publicEntry(
  "the open job's public slug and the form's own random key are the only credentials: it settles only that key's upload",
  async (slug: unknown, applyKey: unknown, fileId: unknown): Promise<FileStatus | null> => {
    // Closed while the recruiter pilot runs, before any input is read (AIV-P2-094).
    candidateSite();
    const id = fileIdSchema.safeParse(fileId);
    return id.success ? asUploader(slug, applyKey, (uploads, u) => uploads.complete(u, id.data)) : null;
  },
);

/** This form's own upload's status, while the scan runs. */
export const applyUploadStatus = publicEntry(
  "the open job's public slug and the form's own random key are the only credentials: it reads only that key's upload status",
  async (slug: unknown, applyKey: unknown, fileId: unknown): Promise<FileStatus | null> => {
    // Closed while the recruiter pilot runs, before any input is read (AIV-P2-094).
    candidateSite();
    const id = fileIdSchema.safeParse(fileId);
    return id.success ? asUploader(slug, applyKey, (uploads, u) => uploads.getStatus(u, id.data)) : null;
  },
);
