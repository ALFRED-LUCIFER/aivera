import { createAudit } from '@credalent/audit/composition';
import { readPersonAsSystem } from '@credalent/candidates/composition';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver } from '@credalent/intake/composition';
import { aiOrUnavailable } from './ai';
import { getDb } from './db';
import { getJobs } from './jobs';
import { getWorkspaces } from './workspace';

let evidence: EvidenceContract | undefined;
/** The app's one evidence module instance (AIV-P1-033 reads a candidate's evidence to cite); every call takes the request context. */
export const getEvidence = (): EvidenceContract =>
  (evidence ??= createEvidence(
    getWorkspaces(),
    createAudit(getDb()),
    undefined,
    createCandidateJobResolver(getJobs()),
    // Drafting an evidence request's message (AIV-P1-038), lazy: an app with no AI shows the template.
    { ai: aiOrUnavailable('evidence.draftRequest'), readPerson: readPersonAsSystem },
  ));
