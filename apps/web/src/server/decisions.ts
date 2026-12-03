import { createAudit } from '@credalent/audit/composition';
import type { ClientShares, DecisionsContract } from '@credalent/decisions';
import { createClientShares, createDecisions } from '@credalent/decisions/composition';
import { workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { getAssessment } from './assessment';
import { getDb } from './db';
import { getJobs } from './jobs';
import { getWorkspaces } from './workspace';

let decisions: DecisionsContract | undefined;
/** The app's one decisions module instance (AIV-P2-010); every call takes the request context from `inActiveWorkspace`. */
export const getDecisions = (): DecisionsContract =>
  (decisions ??= createDecisions(getWorkspaces(), getJobs(), getAssessment(), createAudit(getDb())));

let clientShares: ClientShares | undefined;
/** The client shortlist page (AIV-P2-013): no session; the link's token is the only credential. */
export const getClientShares = (): ClientShares =>
  (clientShares ??= createClientShares({
    db: getDb(),
    audit: createAudit(getDb()),
    workspaceActive: workspaceActiveAsSystem,
  }));
