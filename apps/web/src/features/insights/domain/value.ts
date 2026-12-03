import {
  formatMetric,
  type MetricKey,
  type MetricReading,
  type MetricValue,
  type ThinCompetency,
} from '@credalent/insights';
import { z } from 'zod';
import type { JobRow } from '@/features/jobs-list/domain/jobsList.ts';

export { formatMetric, type MetricKey, type MetricReading, type MetricValue, type ThinCompetency };

/** A decision waiting on a person (AIV-P2-027): Credalent recommends, a person decides. */
export type DecisionItem =
  | { kind: 'pack'; jobId: string; packId: string; job: string; members: number }
  | { kind: 'scorecard'; interviewId: string; candidate: string | null; job: string; round: number; at: Date | null }
  | { kind: 'rubric'; jobId: string; job: string; competencies: number };

/** A thin competency with the names of the top-ranked candidates its real work does not back yet (whom to ask). */
export type ThinRow = ThinCompetency & { candidates: { candidateId: string; name: string | null }[] };

/** A thin row's key: its job and competency. */
export const thinKey = (row: Pick<ThinCompetency, 'jobId' | 'competencyId'>) => `${row.jobId}:${row.competencyId}`;

/** The North Star card, the supporting metrics and the thin evidence, or the error they share when insights failed. */
export type Metrics =
  | {
      status: 'ready';
      northStar: MetricReading;
      passLine: MetricValue;
      supporting: MetricReading[];
      declined: number;
      thin: ThinRow[];
      /** Each approved job's own coverage in whole percent, for the Active jobs table. */
      coverageByJob: Record<string, number | null>;
    }
  | { status: 'error' };

/** The value dashboard as the server hands it to the browser: plain data. */
export type ValueDashboard = {
  /** "5 active jobs, 4 rubrics approved, no completed hires yet. As of 17 Nov 2026." */
  headline: { activeJobs: number; approved: number; asOf: Date };
  metrics: Metrics;
  /** Undecided decision packs, oldest job first: the time to decision row's next step opens the first. */
  waitingPacks: { jobId: string; packId: string }[];
  decisions: DecisionItem[];
  jobs: JobRow[];
};

/** `MetricValue.basis` as the shared `ValueBasis` marker names it. */
export const basisKind = (value: MetricValue): 'observed' | 'baseline' | 'projection' | 'not-available' =>
  value.basis === 'not_yet_available' ? 'not-available' : value.basis;

/** How many hires the North Star rests on: its observed sample's `of`, 0 before the first. */
export const hiresOf = (northStar: MetricReading) =>
  northStar.actual.basis === 'observed' ? (northStar.actual.sample?.of ?? 0) : 0;

/** The baseline's place among the North Star's bars, in whole percent of the longest; 0 with no figure. */
export function barWidths(values: readonly MetricValue[]): number[] {
  const max = Math.max(0, ...values.map((v) => v.value ?? 0));
  return values.map((v) => (max === 0 || v.value === null ? 0 : Math.round((v.value / max) * 100)));
}

/** "About half the typical interview load": the projection against the baseline, in words. */
export function projectionFraction(projection: MetricValue, baseline: MetricValue) {
  if (projection.value === null || baseline.value === null || baseline.value === 0) return null;
  const ratio = projection.value / baseline.value;
  if (ratio < 0.3) return 'quarter';
  if (ratio < 0.42) return 'third';
  if (ratio < 0.6) return 'half';
  if (ratio < 0.7) return 'two_thirds';
  if (ratio < 0.9) return 'three_quarters';
  if (ratio < 1.1) return 'same';
  return 'more';
}

/** What a supporting metric's row points to: an i18n key under `value.supporting.next`, a count and where it opens. */
export type NextStep = { key: string; count?: number; href?: string };

export function nextStep(
  reading: MetricReading,
  context: { declined: number; thin: number; waitingPacks: ValueDashboard['waitingPacks'] },
): NextStep {
  switch (reading.key) {
    case 'shortlist_acceptance_rate':
      return context.declined > 0 ? { key: 'reviewDeclined', count: context.declined } : { key: 'none' };
    case 'evidence_coverage':
      return context.thin > 0 ? { key: 'closeThin', count: context.thin, href: '#thin-evidence' } : { key: 'none' };
    case 'time_to_decision': {
      const [first] = context.waitingPacks;
      return first
        ? {
            key: 'packsWaiting',
            count: context.waitingPacks.length,
            href: `/app/jobs/${first.jobId}/packs/${first.packId}`,
          }
        : { key: 'none' };
    }
    default:
      return reading.actual.basis === 'not_yet_available' ? { key: 'afterFirstHire' } : { key: 'none' };
  }
}

/** The figure, or null when there is none: the page then shows "Not yet available", never a 0. */
export const figure = (key: MetricKey, value: MetricValue) => formatMetric(key, value, 'en');

/** "Add your baseline": a positive number and where it came from (the insights contract checks it again). */
export const baselineFormSchema = z.object({
  value: z.coerce.number<string>().positive().max(10_000),
  source: z.string().trim().min(1).max(200),
});
export type BaselineForm = { value: string; source: string };
export type BaselineErrors = Partial<Record<keyof BaselineForm, true>>;

export function baselineErrors(form: BaselineForm): BaselineErrors {
  const result = baselineFormSchema.safeParse(form);
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((issue) => [issue.path[0], true]));
}

export type SaveBaselineResult = { ok: true } | { ok: false; error: 'invalid' | 'failed' };

/** The "Add your baseline" dialog as its controller hands it to the card. */
export type BaselineView = {
  open: boolean;
  onOpenChange(open: boolean): void;
  values: BaselineForm;
  onChange(field: keyof BaselineForm, value: string): void;
  errors: BaselineErrors;
  pending: boolean;
  failed: boolean;
  onSave(): Promise<void>;
};
