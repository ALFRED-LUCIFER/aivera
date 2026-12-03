import type { Tx } from '@credalent/db';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { z } from 'zod';
import {
  METRIC_KEYS,
  readMetric,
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
};

export type Ports = {
  storeFor(tx: Tx): InsightsStore;
  authorize: WorkspacesContract['authorize'];
};

const metricKey = z.enum(METRIC_KEYS);

export function metricUseCases({ storeFor, authorize }: Ports) {
  return {
    async getMetric(ctx: WorkspaceContext, key: MetricKey): Promise<MetricReading> {
      const parsed = metricKey.parse(key);
      await authorize(ctx, 'insights.view');
      const store = storeFor(ctx.tx);
      const baseline = await store.baseline(ctx.workspaceId, parsed);
      return parsed === 'interviews_per_completed_hire'
        ? readMetric(parsed, await store.hireCounts(ctx.workspaceId), baseline)
        : readMetric(parsed, await store.shortlistCounts(ctx.workspaceId), baseline);
    },
  };
}
