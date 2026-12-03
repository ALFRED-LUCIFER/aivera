// Builds the insights module for an app (ADR-002: only apps and test suites import this).
import type { Tx } from '@credalent/db';
import type { Handler } from '@credalent/db/consumer';
import type { EventDefinition } from '@credalent/db/outbox';
import type { WorkspacesContract } from '@credalent/workspaces';
import { metricUseCases } from './application/metrics.ts';
import type { InsightsContract } from './contracts/index.ts';
import { insightsStore, readModelWriter } from './infrastructure/repository.ts';
import { inbox } from './infrastructure/schema.ts';

// shortcut: the read-model consumers share the `assessment` queue, which every environment already has and consumes,
// so the pilot needs no infrastructure change; give insights its own queue (infra/modules/messaging.bicep) when its
// consumers' volume shows on the assessment queue's lag.
export const INSIGHTS_QUEUE = 'assessment';

export function createInsights(workspaces: Pick<WorkspacesContract, 'authorize'>): InsightsContract {
  return metricUseCases({ storeFor: insightsStore, authorize: (ctx, action) => workspaces.authorize(ctx, action) });
}

type InterviewEvent = EventDefinition<{ interviewId: string; applicationId: string }>;

/**
 * The worker jobs that keep `insights.interview` from the interviews module's `InterviewScheduled.v1` and
 * `InterviewCompleted.v1`, once per message id (`insights.inbox`). The events and `interviewJobOf` (the interviews
 * composition's `readInterviewJobAsSystem`) come from the worker's composition root, so insights needs no package edge
 * to interviews. An interview no longer found is skipped.
 */
export function createInterviewHandlers(config: {
  scheduled: InterviewEvent;
  completed: InterviewEvent;
  interviewJobOf(tx: Tx, workspaceId: string, interviewId: string): Promise<string | null>;
}): Handler<{ interviewId: string; applicationId: string }>[] {
  return [
    {
      event: config.scheduled,
      inbox,
      consumer: 'insights.interview.scheduled',
      async handle(tx, { interviewId }, { workspaceId }) {
        const jobId = await config.interviewJobOf(tx, workspaceId, interviewId);
        if (jobId) await readModelWriter(tx).interviewScheduled(workspaceId, interviewId, jobId);
      },
    },
    {
      event: config.completed,
      inbox,
      consumer: 'insights.interview.completed',
      async handle(tx, { interviewId }, { workspaceId, occurredAt }) {
        const jobId = await config.interviewJobOf(tx, workspaceId, interviewId);
        if (jobId) await readModelWriter(tx).interviewCompleted(workspaceId, interviewId, jobId, new Date(occurredAt));
      },
    },
  ];
}

/**
 * The worker job that keeps `insights.shortlist_decision` from the decisions module's `DecisionsRecorded.v1`: one row
 * per decided member, accepted when the hiring owner chose `advance`. `decisionsOf` is the decisions composition's
 * `readDecisionsAsSystem`. It runs beside intake's stage job on the same event (`createConsumer` runs every handler
 * of a type).
 */
export function createShortlistHandler(config: {
  event: EventDefinition<{ packId: string; jobId: string }>;
  decisionsOf(
    tx: Tx,
    workspaceId: string,
    packId: string,
  ): Promise<{ candidateId: string; decision: 'advance' | 'hold' | 'do_not_advance'; decidedAt: Date }[]>;
}): Handler<{ packId: string; jobId: string }> {
  return {
    event: config.event,
    inbox,
    consumer: 'insights.shortlist.decisions-recorded',
    async handle(tx, { packId, jobId }, { workspaceId }) {
      const decisions = await config.decisionsOf(tx, workspaceId, packId);
      await readModelWriter(tx).shortlistDecided(
        decisions.map((d) => ({
          workspaceId,
          packId,
          candidateId: d.candidateId,
          jobId,
          accepted: d.decision === 'advance',
          decidedAt: d.decidedAt,
        })),
      );
    },
  };
}
