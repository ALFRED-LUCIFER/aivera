import * as z from 'zod/mini';

// The candidate card's view model (AIV-P1-239): the part of get_candidate_evidence's structured content it shows,
// parsed at the trust boundary (the host relays it through postMessage). Narrower than the tool's output
// (features/mcp/domain/assessment.ts), as the ranking's is; content that does not parse shows nothing.

export const CANDIDATE_URI = 'ui://credalent/candidate';

// Links end up in href: Credalent's own https pages only.
const link = z.url({ protocol: /^https$/ });
const citation = z.object({ kind: z.string(), label: z.string(), date: z.string(), link });
const item = z.object({
  provenance: z.string(),
  strength: z.string(),
  provenanceKind: z.enum(['corroborated', 'submitted', 'interviewer', 'claim', 'contradictory', 'awaiting-defence']),
  strengthKind: z.enum(['strong', 'medium', 'supporting', 'claim']),
  counts: z.enum(['backed', 'claimed', 'nothing']),
  citation,
});
const competency = z.object({
  name: z.string(),
  text: z.string(),
  limits: z.array(z.string()),
  evidence: z.array(item),
});
const candidateContent = z.object({
  candidateId: z.string(),
  jobId: z.string(),
  name: z.string(),
  state: z.enum(['assessed', 'reading', 'awaiting_rubric']),
  basis: z.enum(['observed', 'not_yet_available']),
  score: z.nullable(z.object({ backed: z.number(), upTo: z.number() })),
  competencies: z.array(competency),
  gaps: z.array(z.object({ competency: z.string() })),
  link,
});

export type CandidateView = Omit<z.output<typeof candidateContent>, 'basis'> & {
  basis: 'observed' | 'not-available';
};
export type CardEvidence = z.output<typeof item>;

/** A tool result's structured content as the card, or null when it is not get_candidate_evidence's. */
export function candidateView(structuredContent: unknown): CandidateView | null {
  const parsed = candidateContent.safeParse(structuredContent);
  if (!parsed.success) return null;
  const { basis, ...rest } = parsed.data;
  // AGENTS.md 1.6 and 1.7: no score without an assessment, whatever else the content carries.
  return {
    ...rest,
    score: rest.state === 'assessed' ? rest.score : null,
    basis: basis === 'observed' ? 'observed' : 'not-available',
  };
}

const reply = z.object({ summary: z.string(), confirmationId: z.optional(z.string()), link });
const textReply = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })) });

export type RequestReply = { text: string; preview: boolean; link: string | null };

/**
 * request_evidence's answer to the card: its preview, with the Credalent page where a person sends it, or its refusal,
 * as the text the chat would show. Its confirmationId is left out: the card never confirms (ADR-021 point 3c). Null
 * when it says nothing the card can show.
 */
export function requestReply(result: {
  structuredContent?: unknown;
  content?: unknown;
  isError?: boolean;
}): RequestReply | null {
  const parsed = reply.safeParse(result.structuredContent);
  if (!result.isError && parsed.success)
    return { text: parsed.data.summary, preview: parsed.data.confirmationId !== undefined, link: parsed.data.link };
  const refusal = textReply.safeParse(result);
  const text = refusal.success ? refusal.data.content.map((c) => c.text).join('\n') : '';
  return text ? { text, preview: false, link: null } : null;
}
