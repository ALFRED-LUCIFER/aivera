// A job's interview rounds (AIV-P2-095): how many, what each is called, how it is held and which competencies it tests.
// The recruiter decides; a workspace default is where every job's plan starts.
import { z } from 'zod';

/** How a round is held. Video calls run in the interviewer's own meeting software: Credalent has no calls yet. */
export const ROUND_FORMATS = ['video_call', 'phone', 'in_person'] as const;
export type RoundFormat = (typeof ROUND_FORMATS)[number];

export const MAX_ROUNDS = 10;
export const ROUND_NAME_MAX = 60;

export const planRoundSchema = z.strictObject({
  /** "Technical", "Panel"; null shows "Round N". */
  name: z
    .string()
    .trim()
    .max(ROUND_NAME_MAX)
    .nullable()
    .transform((name) => name || null),
  format: z.enum(ROUND_FORMATS),
  /**
   * Null: the candidate's evidence gaps when the interview is planned (how Round 1 has always chosen). A list, possibly
   * empty (a screen that rates no competency): those of the job's approved rubric.
   */
  competencyIds: z.array(z.uuid()).max(50).nullable(),
});
export type PlanRound = z.infer<typeof planRoundSchema>;

export const roundPlanSchema = z.array(planRoundSchema).min(1).max(MAX_ROUNDS);
export type RoundPlan = PlanRound[];

/** The plan a workspace starts with: three rounds on the candidate's gaps, as interviews ran before plans existed. */
export const BUILT_IN_PLAN: RoundPlan = [1, 2, 3].map(() => ({
  name: null,
  format: 'video_call',
  competencyIds: null,
}));

/** The plan a job uses: its own, else the workspace default, else the built-in one. */
export const effectivePlan = (job: RoundPlan | null, workspace: RoundPlan | null): RoundPlan =>
  job ?? workspace ?? BUILT_IN_PLAN;

/**
 * The competencies an interview of `round` tests: the round's chosen ones still in the approved rubric (a re-approved
 * rubric has new ids), or the candidate's gaps when the round names none. Null when the plan has no such round.
 */
export function roundCompetencies(
  plan: RoundPlan,
  round: number,
  inRubric: Set<string>,
  gaps: () => Promise<string[]>,
) {
  const planned = plan[round - 1];
  if (!planned) return null;
  // shortcut: after a rubric is re-approved, a round's chosen competencies drop out (new ids) until the recruiter
  // picks them again; carry them across versions when jobs keeps a competency's identity between versions.
  return planned.competencyIds === null
    ? gaps()
    : Promise.resolve(planned.competencyIds.filter((id) => inRubric.has(id)));
}
