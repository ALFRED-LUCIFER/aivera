import type { Tx } from '@credalent/db';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { z } from 'zod';
import { coverageCounts, type RoleEvidence } from '../domain/evidence.ts';
import {
  METRIC_KEYS,
  readMetric,
  type DecisionCounts,
  type HireCounts,
  type MetricKey,
  type MetricReading,
  type ShortlistCounts,
} from '../domain/metrics.ts';

/** The read models over a workspace-scoped transaction (infrastructure/repository.ts). */
export type InsightsStore = {
  hireCounts(workspaceId: string): Promise<HireCounts>;
  shortlistCounts(workspaceId: string): Promise<ShortlistCounts>;
  baseline(workspaceId: string, key: MetricKey): Promise<{ value: number; source: string } | null>;
  /** Decided packs and the median days from ready to decision (AIV-P2-026). */
  decisionCounts(workspaceId: string): Promise<DecisionCounts>;
  /** Inserts or replaces the workspace's own baseline for a metric (AIV-P2-025). */
  saveBaseline(row: {
    workspaceId: string;
    metric: MetricKey;
    value: number;
    source: string;
    enteredBy: string;
    enteredAt: Date;
  }): Promise<void>;
};

export type Ports = {
  storeFor(tx: Tx): InsightsStore;
  authorize: WorkspacesContract['authorize'];
  /**
   * Every open job with an approved rubric and its ranking's strength words (AIV-P2-026), composed by the app from the
   * jobs and assessment contracts in the member's transaction; they authorise their own reads.
   */
  rolesEvidence(ctx: WorkspaceContext): Promise<RoleEvidence[]>;
};

const metricKey = z.enum(METRIC_KEYS);

export function metricUseCases({ storeFor, authorize, rolesEvidence }: Ports) {
  /** The reading of one metric, the roles read once by the caller when it already has them. */
  async function read(ctx: WorkspaceContext, key: MetricKey, roles?: RoleEvidence[]): Promise<MetricReading> {
    const store = storeFor(ctx.tx);
    const baseline = await store.baseline(ctx.workspaceId, key);
    switch (key) {
      case 'shortlist_acceptance_rate':
        return readMetric(key, await store.shortlistCounts(ctx.workspaceId), baseline);
      case 'evidence_coverage':
        return readMetric(key, coverageCounts(roles ?? (await rolesEvidence(ctx))), baseline);
      case 'time_to_decision':
        return readMetric(key, await store.decisionCounts(ctx.workspaceId), baseline);
      default:
        return readMetric(key, await store.hireCounts(ctx.workspaceId), baseline);
    }
  }

  return {
    read,
    async getMetric(ctx: WorkspaceContext, key: MetricKey): Promise<MetricReading> {
      const parsed = metricKey.parse(key);
      await authorize(ctx, 'insights.view');
      return read(ctx, parsed);
    },
  };
}
