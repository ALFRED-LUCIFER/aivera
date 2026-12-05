'use server';

import { UNNAMED_APPLICANT } from '@credalent/candidates';
import { IntakeError } from '@credalent/intake';
import { log } from '@credalent/observability';
import { ZodError } from 'zod';
import { getFiles } from '@/server/files';
import { getIntake } from '@/server/intake';
import { getWorkspaces, workspaceAction } from '@/server/workspace';
import {
  addApplicantsByLinkSchema,
  addApplicantsSchema,
  checkCvsSchema,
  type AddApplicantsByLinkInput,
  type AddApplicantsInput,
  type AddApplicantsResult,
  type CheckCvsInput,
  type CheckCvsResult,
} from '../domain/addApplicants.ts';
import { checkCleanCvs, linkCleanCvs } from '../domain/linkCleanCvs.ts';

/**
 * "Add applicants" (AIV-P1-019): admins and recruiters (`candidate.create`; the files module checks `file.upload`
 * too); anyone else gets the 403 page, before anything else is looked at. The person is synthetic exactly when the
 * workspace is (AGENTS.md 1.1).
 */
const add = workspaceAction(
  'candidate.create',
  async (ctx, input: AddApplicantsInput): Promise<AddApplicantsResult> => {
    const files = getFiles()?.files;
    if (!files) return { ok: false, error: 'failed' };
    // shortcut: the placeholder is stored in English and shown untranslated; the CV parse names the applicant from the CV (AIV-P1-090).
    const displayName = UNNAMED_APPLICANT;
    const synthetic = (await getWorkspaces().getWorkspace(ctx))?.synthetic ?? false;
    return linkCleanCvs({ files, intake: getIntake() }, ctx, input, { displayName, synthetic });
  },
  { input: addApplicantsSchema },
);

const REFUSALS = {
  confirmation_required: 'confirmationRequired',
  job_not_found: 'jobNotFound',
  batch_already_added: 'alreadyAdded',
} as const;

/** A save's refusal as the dialog shows it; anything else is thrown on. */
function refusal(error: unknown): AddApplicantsResult {
  // Thrown out of the transaction, so a refused job rolls back everything.
  if (error instanceof IntakeError) {
    const refused = REFUSALS[error.code as keyof typeof REFUSALS];
    // The code only, never a candidate value (AGENTS.md 1.2).
    if (!refused) log.warn({ area: 'intake', 'error.code': error.code }, 'add applicants refused');
    return { ok: false, error: refused ?? 'failed' };
  }
  // The schema's literal refuses a missing or false tick before anything is authorised or read.
  if (error instanceof ZodError && error.issues.some((i) => i.path[0] === 'rightToProcessConfirmed')) {
    return { ok: false, error: 'confirmationRequired' };
  }
  throw error;
}

export async function addApplicants(input: AddApplicantsInput): Promise<AddApplicantsResult> {
  try {
    return await add(input);
  } catch (error) {
    return refusal(error);
  }
}

/**
 * Adding through a CV upload link (AIV-P1-231), as `addApplicants`, for the member the link was issued to: the job is
 * the link's stored job, never one from the request, and the link is used in the batch's transaction, so a refused or
 * failed batch leaves it unused and a second batch through it is refused.
 */
const addByLink = workspaceAction(
  'candidate.create',
  async (ctx, { token, ...input }: AddApplicantsByLinkInput): Promise<AddApplicantsResult> => {
    const files = getFiles()?.files;
    if (!files) return { ok: false, error: 'failed' };
    // SAFETY: see "the job is the link's, never the request's" in addApplicants.test.ts (AIV-P1-231).
    const jobId = await getIntake().useUploadLink(ctx, token);
    if (!jobId) return { ok: false, error: 'linkExpired' };
    const synthetic = (await getWorkspaces().getWorkspace(ctx))?.synthetic ?? false;
    const result = await linkCleanCvs(
      { files, intake: getIntake() },
      ctx,
      { ...input, jobId },
      {
        displayName: UNNAMED_APPLICANT,
        synthetic,
      },
    );
    // A refused batch rolls back, so the link stays unused for the next try.
    if (!result.ok) throw new Refused(result);
    return result;
  },
  { input: addApplicantsByLinkSchema },
);

/** Carries a refusal out of the transaction, which rolls it back. */
class Refused extends Error {
  readonly result: AddApplicantsResult;
  constructor(result: AddApplicantsResult) {
    super('refused');
    this.result = result;
  }
}

export async function addApplicantsByLink(input: AddApplicantsByLinkInput): Promise<AddApplicantsResult> {
  try {
    return await addByLink(input);
  } catch (error) {
    if (error instanceof Refused) return error.result;
    return refusal(error);
  }
}

/**
 * The check before adding (AIV-P1-102), behind the same gate as adding: anyone but an admin or recruiter gets the 403
 * page before a file is read. It reads only; nothing is added until the recruiter confirms with `addApplicants`.
 */
const check = workspaceAction(
  'candidate.create',
  async (ctx, input: CheckCvsInput): Promise<CheckCvsResult> => {
    const files = getFiles()?.files;
    if (!files) return { ok: false, error: 'failed' };
    return checkCleanCvs({ files, intake: getIntake() }, ctx, input);
  },
  { input: checkCvsSchema },
);

export async function checkCvs(input: CheckCvsInput): Promise<CheckCvsResult> {
  try {
    return await check(input);
  } catch (error) {
    if (error instanceof IntakeError) {
      // The code only, never a candidate value or file name (AGENTS.md 1.2).
      if (error.code !== 'job_not_found') log.warn({ area: 'intake', 'error.code': error.code }, 'check refused');
      return { ok: false, error: error.code === 'job_not_found' ? 'jobNotFound' : 'failed' };
    }
    throw error;
  }
}
