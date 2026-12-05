import type { FilesContract } from '@credalent/files';
import type { IntakeContract, Source } from '@credalent/intake';
import type { WorkspaceContext } from '@credalent/workspaces';
import {
  RIGHT_TO_PROCESS_KEY,
  type AddApplicantsInput,
  type AddApplicantsResult,
  type CheckCvsInput,
  type CheckCvsResult,
} from './addApplicants.ts';

// Over injected ports, with no I/O of its own, so it sits in domain/ for other features to reuse (the MCP tool
// add_cvs_from_chat, AIV-P1-232). Never a 'use server' file: it trusts its ports.

export type LinkPorts = {
  files: Pick<FilesContract, 'findCleanUpload'>;
  intake: Pick<IntakeContract, 'receiveBatch' | 'checkBatch'>;
};

/** Each file's hash, re-read from the files module, or null when any one is not a clean CV. */
async function readCleanCvs(files: LinkPorts['files'], ctx: WorkspaceContext, fileIds: string[]) {
  const cvs = [];
  for (const fileId of fileIds) {
    // SAFETY: the browser's word that a file is clean is never trusted; the files module's own record decides.
    const clean = await files.findCleanUpload(ctx, fileId);
    if (clean?.purpose !== 'cv') return null;
    cvs.push({ fileId, sha256: clean.sha256 });
  }
  return cvs;
}

/**
 * The check before adding (AIV-P1-102): per clean CV, who it already belongs to and where they are. Nothing is added
 * or stored. A file that is not a clean CV checks nothing.
 */
export async function checkCleanCvs(
  { files, intake }: LinkPorts,
  ctx: WorkspaceContext,
  input: CheckCvsInput,
): Promise<CheckCvsResult> {
  const cvs = await readCleanCvs(files, ctx, input.fileIds);
  if (!cvs) return { ok: false, error: 'notAccepted' };
  const checks = await intake.checkBatch(ctx, { jobId: input.jobId, cvHashes: cvs.map((cv) => cv.sha256) });
  return {
    ok: true,
    checks: cvs.map(({ fileId, sha256 }, i) => {
      const check = checks[i];
      if (!check) throw new Error('the check answered fewer CVs than it was asked');
      const { personId, displayName, ...places } = check;
      return { fileId, key: personId ?? sha256, known: personId !== null, name: displayName, ...places };
    }),
  };
}

/**
 * One application per clean CV the caller uploaded, from `input.source`. A person with only a CV is known by its hash
 * until parsing (AIV-P1-025) reads their name, so the same CV again adds a source to their application. Every file is
 * re-read first, and one that is not a clean CV links nothing. Intake throws `IntakeError('job_not_found')` for a job
 * outside the workspace, and `batch_already_added` when this save's key was confirmed already (AIV-P1-102).
 */
export async function linkCleanCvs(
  { files, intake }: LinkPorts,
  ctx: WorkspaceContext,
  input: Omit<AddApplicantsInput, 'source'> & { source: Source },
  person: { displayName: string; synthetic: boolean },
): Promise<AddApplicantsResult> {
  const cvs = await readCleanCvs(files, ctx, input.fileIds);
  if (!cvs) return { ok: false, error: 'notAccepted' };
  // One save is one batch, whatever its size (AIV-P1-104).
  const { applications } = await intake.receiveBatch(ctx, {
    jobId: input.jobId,
    rightToProcessConfirmed: input.rightToProcessConfirmed,
    wordingKey: RIGHT_TO_PROCESS_KEY,
    batchId: input.batchId,
    arrivals: cvs.map((cv) => ({
      person: { ...person, identifiers: [{ type: 'cv_hash' as const, value: cv.sha256 }] },
      source: input.source,
      fileIds: [cv.fileId],
    })),
  });
  return { ok: true, applications: applications.map(({ applicationId, created }) => ({ applicationId, created })) };
}
