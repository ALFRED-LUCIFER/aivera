import { createAudit } from '@credalent/audit/composition';
import type { CandidatesContract } from '@credalent/candidates';
import { createCandidates, recordDeletionRequest } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db/with-workspace';
import { createEvidenceRecords } from '@credalent/evidence/composition';
import { applicationRecords, createCandidateJobResolver } from '@credalent/intake/composition';
import { getDb } from './db';
import { getJobs } from './jobs';
import { getAudit } from './operator';
import { getWorkspaces } from './workspace';

let candidates: CandidatesContract | undefined;
/**
 * The app's one candidates module instance, with duplicate merge wired (AIV-P1-018): applications and evidence move by
 * intake's and evidence's own calls; team notes are authorised against the candidate's application (AIV-P1-208). Every call takes the request context from `inActiveWorkspace`.
 */
export const getCandidates = (): CandidatesContract =>
  (candidates ??= createCandidates(getWorkspaces(), undefined, {
    audit: createAudit(getDb()),
    applications: applicationRecords,
    evidence: createEvidenceRecords(),
    candidateJob: createCandidateJobResolver(getJobs()),
  }));

/**
 * The candidate's request to delete their data from a signed delete-data link (AIV-P2-090), in the link's workspace
 * under row-level security: recorded once and audited as the candidate. The caller has verified the link's signature.
 */
export const recordCandidateDeletionRequest = (workspaceId: string, candidateId: string) =>
  withWorkspace(getDb(), workspaceId, (tx) =>
    recordDeletionRequest(tx, workspaceId, candidateId, getAudit(), new Date()),
  );
