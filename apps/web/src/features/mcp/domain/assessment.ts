import type { CompetencyResult } from '@credalent/assessment';
import type { EvidenceItemView } from '@credalent/evidence';
import { defaultTimeZone, type getTranslations } from '@credalent/i18n';
import { z } from 'zod';
import { evidenceCards } from '@/features/evidence-profile/domain/evidenceCards';
import { needRows } from '@/features/evidence-profile/domain/needs';
import { evidenceAnchor, profileHref } from '@/features/evidence-profile/domain/profile';
import type { CandidateRow } from '@/features/ranking/domain/ranking';

// The ranking and evidence tools (AIV-P1-233, AIV-P1-234), within ADR-021 point 1: ids, the display name, backed
// scores with their claim range and basis, citations as references (kind, label, date and a deep link into
// Credalent) and the gaps to close. The output schemas name no field for contact details, CV text, excerpts, file or
// source links, notes or transcripts, so `mcpTool`'s parse strips any that a handler passed (AGENTS.md 1.9).

type T = Awaited<ReturnType<typeof getTranslations>>;
const summary = z.string();
const joined = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ');

/** Every number states its basis (AGENTS.md 1.7): a stored assessment is observed; none yet is not yet available. */
const basis = z.enum(['observed', 'not_yet_available']);

const citationOutput = z.object({ kind: z.string(), label: z.string(), date: z.iso.date(), link: z.url() });
type Citation = z.output<typeof citationOutput>;

// The day in the workspace's time zone (AGENTS.md 3.9), as YYYY-MM-DD.
const day = new Intl.DateTimeFormat('en-CA', { timeZone: defaultTimeZone });

const profileLink = (origin: string, candidateId: string, jobId: string) =>
  `${origin}${profileHref(candidateId, jobId)}`;

/** A cited item as a reference: its source's kind, label and date, and a link to the item on the profile. */
function citationOf(t: T, origin: string, jobId: string, item: EvidenceItemView): Citation {
  return {
    kind: t(`evidence.duplicate.kind.${item.source.kind}`),
    label: item.source.label,
    date: day.format(item.source.capturedAt),
    link: `${profileLink(origin, item.candidateId, jobId)}#${evidenceAnchor(item.id)}`,
  };
}

const citationText = (c: Citation) => joined(c.kind, c.label, c.date, c.link);

const scoreOutput = z.object({ backed: z.number().int(), upTo: z.number().int(), basis, text: z.string() });
const scoreOf = (t: T, backed: number, upTo: number) => ({
  backed,
  upTo,
  basis: 'observed' as const,
  text: t('score.backedUpToCompact', { backed, upTo }),
});

// --- get_ranking (AIV-P1-233) ---

/** A page of the ranking: 20 by default; `cursor` is the next page's start, from the previous page's `nextCursor`. */
export const RANKING_PAGE = 20;
export const getRankingInput = z.strictObject({
  jobId: z.uuid(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
});
export const getRankingOutput = z.object({
  jobId: z.uuid(),
  basis,
  total: z.number().int().nonnegative(),
  candidates: z.array(
    z.object({
      candidateId: z.uuid(),
      name: z.string(),
      rank: z.number().int().positive(),
      score: scoreOutput,
      reason: z.object({ text: z.string(), claim: z.boolean(), citation: citationOutput.nullable() }).nullable(),
      gaps: z.array(z.string()),
      link: z.url(),
    }),
  ),
  nextCursor: z.string().optional(),
  // While candidates are still being assessed (AIV-P1-246): counts only, observed.
  progress: z
    .object({ stillAssessing: z.number().int().positive(), received: z.number().int().positive(), basis })
    .optional(),
  summary,
});

/** An assessed row of the ranking page's rows (`toCandidateRows`), with its cited item when the member may read it. */
export type RankedRow = Pick<CandidateRow, 'personId' | 'name'> & {
  score: NonNullable<CandidateRow['score']>;
  cited: EvidenceItemView | null;
};

/**
 * One page of the job's ranking in rank order, nobody left out (AGENTS.md 1.5): `total` assessed, `start` the page's
 * first position. `awaitingRubric` while no scoring guide is approved. Lower-ranked candidates are on later pages.
 */
export function getRankingResult(
  t: T,
  origin: string,
  jobId: string,
  page: { rows: readonly RankedRow[]; total: number; start: number; awaitingRubric: boolean },
  progress: { stillAssessing: number; received: number } | null = null,
): z.input<typeof getRankingOutput> {
  // Above the list, as the widget shows it: the ranking will still change (AIV-P1-246).
  const changing = progress && {
    progress: { ...progress, basis: 'observed' as const },
    line: t('mcp.ranking.stillAssessing', { count: progress.stillAssessing, total: progress.received }),
  };
  if (page.total === 0)
    return {
      jobId,
      basis: 'not_yet_available',
      total: 0,
      candidates: [],
      ...(changing && { progress: changing.progress }),
      summary: [changing?.line, t(page.awaitingRubric ? 'mcp.ranking.awaitingRubric' : 'mcp.ranking.none')]
        .filter(Boolean)
        .join('\n'),
    };
  const candidates = page.rows.map(({ personId, name, score, cited }) => {
    const reason = score.reason && {
      // The ranking row's own reason line; a claim says it counts 0 (AGENTS.md 1.6).
      text: `${t(score.reason.claim ? 'ranking.reason.claim' : 'ranking.reason.backed')} ${score.reason.competency}${t(
        score.reason.claim ? 'ranking.reason.claimLevel' : 'ranking.reason.backedLevel',
        { level: score.reason.level },
      )}`,
      claim: score.reason.claim,
      citation: cited && citationOf(t, origin, jobId, cited),
    };
    return {
      candidateId: personId,
      name: name ?? t('ranking.unnamed'),
      rank: score.rank,
      score: scoreOf(t, score.backedScore, score.upperBound),
      reason: reason ?? null,
      gaps: score.missing,
      link: profileLink(origin, personId, jobId),
    };
  });
  const next = page.start + page.rows.length;
  const more = next < page.total;
  const lines = candidates.map((c) =>
    [
      joined(`#${c.rank} ${c.name}`, c.score.text, c.link),
      c.reason && `  ${c.reason.text}${c.reason.citation ? ` (${citationText(c.reason.citation)})` : ''}`,
      c.gaps.length > 0 && `  ${t('mcp.ranking.gaps', { competencies: c.gaps.join(', ') })}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  return {
    jobId,
    basis: 'observed',
    total: page.total,
    candidates,
    ...(more && { nextCursor: String(next) }),
    ...(changing && { progress: changing.progress }),
    summary: [
      changing?.line,
      ...lines,
      candidates.length > 0 ? t('mcp.ranking.shown', { from: page.start + 1, to: next, total: page.total }) : null,
      more ? t('mcp.ranking.more', { cursor: String(next) }) : null,
      candidates.some((c) => c.gaps.length > 0) ? t('mcp.ranking.thin') : null,
      t('mcp.ranking.orders'),
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

// --- get_candidate_evidence (AIV-P1-234) ---

export const getCandidateEvidenceInput = z.strictObject({ candidateId: z.uuid(), jobId: z.uuid() });
export const getCandidateEvidenceOutput = z.object({
  candidateId: z.uuid(),
  jobId: z.uuid(),
  name: z.string(),
  // Why there is no score yet, or that there is one: the candidate card says which (AIV-P1-239).
  state: z.enum(['assessed', 'reading', 'awaiting_rubric']),
  basis,
  score: scoreOutput.nullable(),
  competencies: z.array(
    z.object({
      name: z.string(),
      proven: z.number().int(),
      upTo: z.number().int(),
      needed: z.number().int(),
      text: z.string(),
      // What the cited evidence does not show (AGENTS.md 1.6), in Credalent's words; a claim stored at Claim only states none.
      limits: z.array(z.string()),
      evidence: z.array(
        z.object({
          provenance: z.string(),
          strength: z.string(),
          // The same two as keys, for the card's ProvenanceTag and StrengthMeter (AIV-P1-239).
          provenanceKind: z.enum([
            'corroborated',
            'submitted',
            'interviewer',
            'claim',
            'contradictory',
            'awaiting-defence',
          ]),
          strengthKind: z.enum(['strong', 'medium', 'supporting', 'claim']),
          // Behind the backed level, or a claim that only widens the "up to" figure.
          counts: z.enum(['backed', 'claimed', 'nothing']),
          text: z.string(),
          citation: citationOutput,
        }),
      ),
    }),
  ),
  gaps: z.array(z.object({ competency: z.string(), nextStep: z.string() })),
  link: z.url(),
  summary,
});

/** The candidate's stored result on the approved scoring guide, with the evidence it cites; null while not assessed. */
type AssessedEvidence = {
  backedScore: number;
  upperBound: number;
  results: readonly CompetencyResult[];
  names: ReadonlyMap<string, string>;
  evidence: readonly EvidenceItemView[];
};

/**
 * One candidate's evidence for one job, heaviest competency first: each one's level against the need, in the profile's
 * words, and the items it cites as provenance and strength in words with a reference; contradicted items stay listed,
 * counting nowhere. A competency proven below the need is a gap whose next step is to request evidence, never a reason
 * to reject (AGENTS.md 1.6). Not assessed yet, or no scoring guide approved: no score, basis "not yet available".
 */
export function getCandidateEvidenceResult(
  t: T,
  origin: string,
  ids: { candidateId: string; jobId: string },
  name: string | null,
  assessed: AssessedEvidence | 'reading' | 'awaiting_rubric',
): z.input<typeof getCandidateEvidenceOutput> {
  const { candidateId, jobId } = ids;
  const link = profileLink(origin, candidateId, jobId);
  const shownName = name ?? t('ranking.unnamed');
  if (typeof assessed === 'string')
    return {
      candidateId,
      jobId,
      name: shownName,
      state: assessed,
      basis: 'not_yet_available',
      score: null,
      competencies: [],
      gaps: [],
      link,
      summary: [
        shownName,
        t(assessed === 'awaiting_rubric' ? 'mcp.ranking.awaitingRubric' : 'mcp.evidence.reading'),
        link,
      ].join('\n'),
    };
  const { results, names, evidence } = assessed;
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const needs = new Map(needRows(results, names, evidence).map((row) => [row.competencyId, row]));
  // canOpenFiles false: a card's chips then name no file id; only the cards' items and words are used here.
  const competencies = evidenceCards(results, names, evidence, false).flatMap((card) => {
    const need = needs.get(card.competencyId);
    if (!need) return [];
    const short = need.needed - need.proven;
    const upTo = Math.max(need.proven, need.claimed);
    // AIV-P1-257: with nothing inspected there is no shortfall to report, as on the profile; it stays a gap to close.
    const text =
      need.inspected === false
        ? t('mcp.evidence.notInspected', { upTo, needed: need.needed })
        : t('decisionPack.overview.detail', {
            proven: need.proven,
            upTo,
            needed: need.needed,
            state: short < 0 ? 'above' : short === 0 ? 'meets' : 'short',
            short,
          });
    const cited = card.items.flatMap((shown) => {
      const item = byId.get(shown.id);
      const words = shown.own ?? card.lead;
      if (!item || !words) return [];
      // SAFETY: an item behind the proven level is the only kind that counts; a claim only widens "up to" (AGENTS.md 1.6).
      const counts = shown.highlighted ? ('backed' as const) : ('claimed' as const);
      return [{ item, provenance: words.provenance, strength: words.strength, counts }];
    });
    // Contradictions stay visible: a contradicted item is cited nowhere, so it is listed from the evidence itself.
    const contradicted = evidence
      .filter(
        (item) =>
          item.provenance === 'contradictory' &&
          item.competencies.some((l) => l.competencyId === card.competencyId) &&
          !cited.some((c) => c.item.id === item.id),
      )
      .map((item) => ({
        item,
        provenance: 'contradictory' as const,
        strength: item.strength,
        counts: 'nothing' as const,
      }));
    return [
      {
        name: card.name,
        proven: need.proven,
        upTo,
        needed: need.needed,
        text,
        limits: card.limits,
        evidence: [...cited, ...contradicted].map(({ item, provenance, strength: stored, counts }) => {
          const citation = citationOf(t, origin, jobId, item);
          // The candidate's word only (a claim, or one to check in interview) reads "Claim only", whatever it is stored at.
          const strength = item.provenance === 'claim' || item.provenance === 'awaiting-defence' ? 'claim' : stored;
          return {
            provenance: t(`evidence.provenance.${provenance}`),
            strength: t(`rubric.strength.${strength}`),
            provenanceKind: provenance,
            strengthKind: strength,
            counts,
            text:
              item.provenance === 'claim'
                ? t('mcp.evidence.claim', { kind: citation.kind })
                : joined(
                    citation.kind,
                    citation.label,
                    t(`rubric.strength.${strength}`),
                    t(`evidence.provenance.${provenance}`),
                  ),
            citation,
          };
        }),
      },
    ];
  });
  const gaps = competencies
    .filter((c) => c.proven < c.needed)
    .map((c) => ({ competency: c.name, nextStep: t('mcp.evidence.request') }));
  const score = scoreOf(t, assessed.backedScore, assessed.upperBound);
  return {
    candidateId,
    jobId,
    name: shownName,
    state: 'assessed',
    basis: 'observed',
    score,
    competencies,
    gaps,
    link,
    summary: [
      joined(shownName, score.text),
      ...competencies.flatMap((c) => [
        `${c.name}: ${c.text}`,
        ...(c.limits.length > 0 ? [`  ${t('mcp.evidence.limits', { limits: c.limits.join(' ') })}`] : []),
        ...c.evidence.map((e) => `  ${e.text} (${citationText(e.citation)})`),
      ]),
      ...gaps.map((g) => t('mcp.evidence.gap', { competency: g.competency, nextStep: g.nextStep })),
      gaps.length > 0 ? t('mcp.ranking.thin') : null,
      t('mcp.evidence.open', { link }),
    ]
      .filter(Boolean)
      .join('\n'),
  };
}
