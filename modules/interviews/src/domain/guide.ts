// The interview guide (AIV-P2-003): per competency to investigate, a candidate-facing description, two or three
// questions and an optional live task, each citing the evidence it probes. Pure. Guidance for a person: nothing here
// changes a score, stage or rank (AGENTS.md 1.5).
import { z } from 'zod';

/** `ready`: questions stored. `no_gaps`: no competency of the interview is a gap. `failed`: "Guide could not be generated". */
export const GUIDE_STATUSES = ['ready', 'no_gaps', 'failed'] as const;
export type GuideStatus = (typeof GUIDE_STATUSES)[number];
export const AI_POLICIES = ['allowed_with_disclosure', 'not_allowed'] as const;

// What a question or task rests on: an evidence item's exact words, or (`itemId` null) the competency's rubric line.
const citations = z
  .array(z.strictObject({ itemId: z.string().min(1).nullable(), quote: z.string().min(1).max(1_000) }))
  .min(1);

/**
 * One competency of a stored guide, checked when the assessment's draft enters this module (AGENTS.md 3.7): the
 * question shape is the suggested questions', so the scorecard shows and marks either the same way.
 */
export const guideGapSchema = z.strictObject({
  competencyId: z.string().min(1),
  description: z.string().min(1).max(1_000),
  questions: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(500),
        strongAnswer: z.string().min(1).max(500),
        weakAnswer: z.string().min(1).max(500),
        citations,
      }),
    )
    .max(3),
  liveTask: z
    .strictObject({
      scenario: z.string().min(1).max(2_000),
      minutes: z.number().int().min(5).max(20),
      aiPolicy: z.enum(AI_POLICIES),
      citations,
    })
    .nullable(),
  probe: z.string().min(1).max(500).nullable(),
});
export type GuideGap = z.infer<typeof guideGapSchema>;

/** The assessment's draft of one interview's guide, as this module takes it. */
export const guideDraftSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('no_gaps') }),
  z.strictObject({ status: z.literal('failed'), reason: z.string().regex(/^\w{1,60}$/) }),
  z.strictObject({
    status: z.literal('ready'),
    promptVersion: z.string().min(1).max(100),
    gaps: z.array(guideGapSchema).min(1).max(3),
  }),
]);
export type GuideDraft = z.infer<typeof guideDraftSchema>;

/** The audit note of a stored guide: "Round 1 guide generated from 2 evidence gaps." */
export const guideNote = (round: number, gaps: number) =>
  `Round ${round} guide generated from ${gaps} evidence ${gaps === 1 ? 'gap' : 'gaps'}.`;
