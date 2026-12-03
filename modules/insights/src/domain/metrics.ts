// Metrics that state their basis (AIV-P2-024, AGENTS.md 1.7). Pure: the counts come from the read models.

export const BASES = ['observed', 'baseline', 'projection', 'not_yet_available'] as const;
export type Basis = (typeof BASES)[number];

/** A note the page shows with the value, as an i18n key under `insights.note`. */
export type MetricNote = 'small_sample' | 'illustrative_baseline';

/**
 * A figure and its basis. The union makes a number without a basis, and a figure while there is none ("not yet
 * available" is null, never 0), impossible to build. `sample` is the count the figure rests on: `n` of `of`.
 */
export type MetricValue =
  | { basis: 'not_yet_available'; value: null }
  | {
      basis: Exclude<Basis, 'not_yet_available'>;
      value: number;
      sample?: { n: number; of: number };
      note?: MetricNote;
      /** A baseline the workspace entered: where it came from, in their words. */
      source?: string;
    };

/** One metric as the pages read it: the workspace's own figure, the baseline it is compared with, and the estimate. */
export type MetricReading = { key: MetricKey; actual: MetricValue; baseline: MetricValue; projection: MetricValue };

/** How long an interview holds its interviewer: the interviews module's clash window (`INTERVIEW_MINUTES`). */
export const INTERVIEW_HOURS = 1;

/** Below this many in the sample, an observed figure says "Small sample". */
export const MIN_SAMPLE = 10;

export const NOT_YET_AVAILABLE = { basis: 'not_yet_available', value: null } as const satisfies MetricValue;

export const METRIC_KEYS = [
  'interviews_per_completed_hire',
  'shortlist_acceptance_rate',
  // AIV-P2-026: the supporting metrics.
  'evidence_coverage',
  'time_to_decision',
  'candidates_interviewed_per_completed_hire',
  'hiring_manager_hours_per_hire',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

/** The counts behind interviews per completed hire, from `insights.interview` and `insights.hire`. */
export type HireCounts = {
  /** Hires completed in the workspace. */
  hires: number;
  /** Interviews held on jobs with at least one completed hire. */
  interviewsOnHiredJobs: number;
  /** Jobs with an interview scheduled or held and no completed hire yet: their rounds are under way. */
  jobsUnderWay: number;
  /** Interviews scheduled or held on those jobs. */
  interviewsOnJobsUnderWay: number;
  /** Distinct applications with an interview held on jobs with a completed hire (AIV-P2-026). */
  candidatesOnHiredJobs: number;
  /** Distinct applications with an interview scheduled or held on jobs under way. */
  candidatesOnJobsUnderWay: number;
  /** Interviews the job's hiring owner held on jobs with a completed hire. */
  ownerInterviewsOnHiredJobs: number;
  /** Interviews the job's hiring owner holds or held on jobs under way. */
  ownerInterviewsOnJobsUnderWay: number;
};

/** Decided packs and the median days from ready to their decision, from `insights.pack` and `shortlist_decision`. */
export type DecisionCounts = { decided: number; medianDays: number | null };

/** The top 10 of each job with an approved rubric: competency cells, and those backed by real work (domain/evidence.ts). */
export type CoverageCounts = { roles: number; cells: number; backed: number };

/** The counts behind the shortlist acceptance rate, from `insights.shortlist_decision`. */
export type ShortlistCounts = { decided: number; accepted: number };

export type Counts = {
  interviews_per_completed_hire: HireCounts;
  shortlist_acceptance_rate: ShortlistCounts;
  evidence_coverage: CoverageCounts;
  time_to_decision: DecisionCounts;
  candidates_interviewed_per_completed_hire: HireCounts;
  hiring_manager_hours_per_hire: HireCounts;
};

type Definition<K extends MetricKey> = {
  format: 'number' | 'percent' | 'days' | 'hours';
  /** Shown as the baseline until the workspace enters its own, labelled illustrative; null: no baseline at all. */
  illustrativeBaseline: number | null;
  /** The action the metric points to, as an i18n key under `insights.next`. */
  nextStep: string;
  actual(counts: Counts[K]): MetricValue;
  projection(counts: Counts[K]): MetricValue;
};

/** `n / of` as a figure with its sample, or not yet available when nothing was counted. */
const measured = (basis: 'observed' | 'projection', n: number, of: number): MetricValue => {
  if (of === 0) return NOT_YET_AVAILABLE;
  const value: MetricValue = { basis, value: n / of, sample: { n, of } };
  return basis === 'observed' && of < MIN_SAMPLE ? { ...value, note: 'small_sample' } : value;
};

export const METRICS: { [K in MetricKey]: Definition<K> } = {
  // The North Star (PRODUCT.md): interviews held on hired jobs / hires completed. Observed only once a hire completes.
  // Projection: interviews scheduled or held on jobs whose rounds are under way / those jobs.
  // shortcut: the projection counts one hire per job and keeps a scheduled interview that was later cancelled (no
  // cancellation event yet); count openings and cancellations when the jobs and interviews modules publish them.
  interviews_per_completed_hire: {
    format: 'number',
    illustrativeBaseline: 18,
    nextStep: 'add_baseline',
    actual: (c) => measured('observed', c.interviewsOnHiredJobs, c.hires),
    projection: (c) => measured('projection', c.interviewsOnJobsUnderWay, c.jobsUnderWay),
  },
  // Submitted candidates the hiring manager agreed to interview: pack members decided `advance` / members decided.
  shortlist_acceptance_rate: {
    format: 'percent',
    illustrativeBaseline: null,
    nextStep: 'review_declined',
    actual: (c) => measured('observed', c.accepted, c.decided),
    projection: () => NOT_YET_AVAILABLE,
  },
  // Competency cells backed by real work, over the top 10 of every job with an approved rubric; its sample is the roles.
  evidence_coverage: {
    format: 'percent',
    illustrativeBaseline: null,
    nextStep: 'close_thin',
    actual: (c) =>
      c.cells === 0
        ? NOT_YET_AVAILABLE
        : { basis: 'observed', value: c.backed / c.cells, sample: { n: c.roles, of: c.roles } },
    projection: () => NOT_YET_AVAILABLE,
  },
  // Shortlist to go or no-go: the median days from a pack made ready to its decision; its sample is the decided packs.
  time_to_decision: {
    format: 'days',
    illustrativeBaseline: null,
    nextStep: 'packs_waiting',
    actual: (c) =>
      c.medianDays === null || c.decided === 0
        ? NOT_YET_AVAILABLE
        : { basis: 'observed', value: c.medianDays, sample: { n: c.decided, of: c.decided } },
    projection: () => NOT_YET_AVAILABLE,
  },
  // Distinct candidates interviewed on hired jobs / hires; projection as the North Star's, one hire per job.
  candidates_interviewed_per_completed_hire: {
    format: 'number',
    illustrativeBaseline: 8,
    nextStep: 'after_first_hire',
    actual: (c) => measured('observed', c.candidatesOnHiredJobs, c.hires),
    projection: (c) => measured('projection', c.candidatesOnJobsUnderWay, c.jobsUnderWay),
  },
  // The hiring owner's interview hours per hire, at INTERVIEW_HOURS each.
  // shortcut: counts only the interviews the hiring owner holds, at one hour each (the interviews module's clash
  // window), not their review time; count it when the decision pack records time spent.
  hiring_manager_hours_per_hire: {
    format: 'hours',
    illustrativeBaseline: 24,
    nextStep: 'after_first_hire',
    actual: (c) => measured('observed', c.ownerInterviewsOnHiredJobs * INTERVIEW_HOURS, c.hires),
    projection: (c) => measured('projection', c.ownerInterviewsOnJobsUnderWay * INTERVIEW_HOURS, c.jobsUnderWay),
  },
};

/** The workspace's own baseline wins; otherwise the illustrative one, labelled so; otherwise none. */
export function baselineOf(key: MetricKey, entered: { value: number; source: string } | null): MetricValue {
  if (entered) return { basis: 'baseline', value: entered.value, source: entered.source };
  const illustrative = METRICS[key].illustrativeBaseline;
  return illustrative === null
    ? NOT_YET_AVAILABLE
    : { basis: 'baseline', value: illustrative, note: 'illustrative_baseline' };
}

export function readMetric<K extends MetricKey>(
  key: K,
  counts: Counts[K],
  entered: { value: number; source: string } | null,
): MetricReading {
  const definition: Definition<K> = METRICS[key];
  return {
    key,
    actual: definition.actual(counts),
    baseline: baselineOf(key, entered),
    projection: definition.projection(counts),
  };
}

/**
 * The figure as text ("78%", "9.5", "~18" for an illustrative baseline), or null when there is none: the page then
 * shows the "Not yet available" marker, never a 0.
 */
export function formatMetric(key: MetricKey, metric: MetricValue, locale = 'en'): string | null {
  if (metric.value === null) return null;
  const { format } = METRICS[key];
  const text = new Intl.NumberFormat(locale, {
    ...(format === 'percent' && { style: 'percent' }),
    ...(format === 'days' && { style: 'unit', unit: 'day', unitDisplay: 'long' }),
    maximumFractionDigits: format === 'number' || format === 'hours' ? 1 : 0,
  }).format(metric.value);
  const unit = format === 'hours' ? `${text} h` : text;
  return metric.note === 'illustrative_baseline' ? `~${unit}` : unit;
}
