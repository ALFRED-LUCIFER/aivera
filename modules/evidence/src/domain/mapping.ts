// Evidence mapped to a job's competencies (AIV-P1-027): the deterministic guards after the model. Pure. The model only
// suggests a strength; these rules decide what is stored, and the lowest applicable cap wins. A gap is never negative
// evidence: it lowers nothing and is never a reason to reject (AGENTS.md 1.6).
import { strengthCapOf, type AuthorshipClass } from './repository.ts';
import type { Provenance, SourceKind, Strength } from './evidence.ts';
import type { Citation, GradeReason, SkillGrade } from './skill-signals/classify.ts';

const RANK: Record<Strength, number> = { claim: 0, supporting: 1, medium: 2, strong: 3 };
const lowest = (...strengths: Strength[]) =>
  strengths.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), 'strong' as Strength);

export const CLAIM_LIMIT = 'A claim until a document or a second source supports it.';
export const OWN_ACCOUNT_LIMIT = "The candidate's own account: a claim until a second, independent source supports it.";
/** The limit of real work no second source has checked (AIV-P1-273), and the check that would make it Strong. */
export const SECOND_SOURCE_LIMIT =
  'Real work with clear authorship, not yet checked by a second source: Medium until an independent source confirms it.';
export const SECOND_SOURCE_CHANGE =
  'A second, independent source would make this Strong: a reference call from someone who saw the work, or a pull request another maintainer merged.';

/**
 * Each source kind other than a repository or a CV (AIV-P1-087), so a new kind cannot be added without a decision:
 * `cap`, the strongest it can back: nobody else can inspect how a document, a submission or a page the candidate
 * published was made, and a reference call or an interview note is an indirect signal (the Rubric page's Supporting);
 * `ownAccount`, written by the candidate, so alone it is a claim. Neither these nor an interview note is independent
 * of the candidate; only a reference call is (`isIndependent` in corroboration.ts). A CV is a claim by the claim rule.
 */
const KINDS: Record<Exclude<SourceKind, 'repository' | 'cv'>, { cap: Strength; ownAccount: boolean }> = {
  document: { cap: 'medium', ownAccount: true },
  shipped_product: { cap: 'medium', ownAccount: true },
  portal_submission: { cap: 'medium', ownAccount: true },
  reference_call: { cap: 'supporting', ownAccount: false },
  interview_note: { cap: 'supporting', ownAccount: false },
};

// shortcut: assumes the web and worker hosts' clocks agree within 2 s, and that a request stamped inside its own
// transaction (a contradiction resolved, a CV parsed, a portal answer) commits within 2 s of the stamp; stamp requests
// from the database clock at enqueue if pilot telemetry shows a coalesced request whose evidence its run missed.
/**
 * Clock skew allowed between worker replicas (AIV-P1-184): a run whose start is stamped this soon after a request may
 * have read the evidence before the request's was written.
 */
export const COALESCE_MARGIN_MS = 2_000;

/**
 * Whether a mapping request is already served (AIV-P1-184): the newest run for the same workspace, candidate and job
 * (the caller's query) started after the request was made, so it read every source the request was for.
 */
export const servedBy = (requestedAt: Date, newestRunAt: Date | null) =>
  newestRunAt !== null && newestRunAt.getTime() > requestedAt.getTime() + COALESCE_MARGIN_MS;

/** The highest level 0–5 a link can show under each ceiling: expert needs Strong; an indirect signal shows 2 at most. */
// shortcut: a first calibration of level against strength; revisit it with the pilot's rubric reviews.
const LEVEL_CAP: Record<Strength, number> = { strong: 5, medium: 4, supporting: 2, claim: 1 };

/** One of the candidate's sources as the model saw it. */
export type MapSource = {
  id: string;
  kind: SourceKind;
  /** The repository read's authorship class; null when nothing was measured (or not a repository). */
  authorship: AuthorshipClass | null;
  /** Whether the repository read matched commits by a GitHub login the candidate supplied; false for other kinds. */
  hasLogin: boolean;
  /** Spans of the text the model saw that are declaration-level skill signals only (a manifest, a README, tests/). */
  declarationSpans: { start: number; end: number }[];
  /** Spans of a repository's text that are a document the candidate wrote (a test plan, AIV-P1-186): Medium at most. */
  documentSpans: { start: number; end: number }[];
  /** Spans of the grade lines that say the scan found nothing or could not tell: quoting one is no evidence at all. */
  noEvidenceSpans: { start: number; end: number }[];
  /** Spans of a repository's test files (AIV-P1-186): code, and comments in the candidate's own words. */
  fileSpans: { start: number; end: number }[];
  /** Each skill-grade line by skill (`blockEnd`: the end of its file citations): for the skill's competencies only. */
  gradeLines: { skill: string; quote: string; start: number; end: number; blockEnd: number }[];
};

/** A repository source's skill grade for one competency of the rubric version (AIV-P1-072). */
export type MapGrade = {
  sourceId: string;
  competencyId: string;
  skill: string;
  grade: SkillGrade;
  reason: GradeReason;
  filesInspected: number;
};

/** One link the model suggested, after the citation contract checked its quotes. */
export type ModelLink = {
  competencyId: string;
  strength: Strength;
  label: 'submitted' | 'claim';
  level: number;
  limit: string;
  citations: { sourceId: string; quote: string; start: number; end: number }[];
};

/** One citation of a model link, its span indexing the text the model saw for its source (AIV-P1-260). */
export type SourceLink = Omit<ModelLink, 'citations'> & { start: number; end: number };

/**
 * One source a mapping run sent to the model (AIV-P1-260): a hash of exactly what the model saw for it and what it was
 * mapped against, and the links the model gave for it. The quote is not stored again: it is cut from the same text.
 */
export type RunSource = { sourceId: string; fingerprint: string; links: SourceLink[] };

/**
 * A source's fingerprint: its text as `sourceText` built it (label, excerpts, grade lines, citation lines, test files),
 * the rubric version and the mapping prompt version. Any change to one maps the source again.
 */
export const sourceFingerprint = (
  hash: (input: string) => string,
  text: string,
  rubricVersionId: string,
  promptVersion: string,
) => hash(JSON.stringify([rubricVersionId, promptVersion, text]));

/** The model's links one per citation, by the source each cites, in the answer's order. */
export function linksBySource(links: readonly ModelLink[]): Map<string, SourceLink[]> {
  const by = new Map<string, SourceLink[]>();
  for (const { citations, ...link } of links)
    for (const { sourceId, start, end } of citations)
      by.set(sourceId, [...(by.get(sourceId) ?? []), { ...link, start, end }]);
  return by;
}

/** A run's stored links as the guards take them, source by source, each quote cut again from its source's text. */
export const modelLinksOf = (sources: readonly RunSource[], textOf: (sourceId: string) => string): ModelLink[] =>
  sources.flatMap(({ sourceId, links }) =>
    links.map(({ start, end, ...link }) => ({
      ...link,
      citations: [{ sourceId, quote: textOf(sourceId).slice(start, end), start, end }],
    })),
  );

export type MappedLink = {
  competencyId: string;
  sourceId: string;
  excerpt: string;
  start: number;
  end: number;
  strength: Strength;
  provenance: Provenance;
  level: number;
  limit: string;
  /** The lowest cap the guards found; below Strong, the link has headroom "What would change this" can name. */
  ceiling: Strength;
};

/** Why a suggested link was not stored. `claim_above_supporting` and `unknown_competency` are guard failures. */
export type DiscardReason =
  'unknown_competency' | 'unknown_source' | 'claim_above_supporting' | 'no_evidence_grade' | 'outside_request';

/** A skill grade's ceiling (the ticket's table); null for NO_EVIDENCE and UNABLE_TO_VERIFY: no link, a gap. */
export function gradeCap(grade: SkillGrade, reason: GradeReason): Strength | null {
  if (grade === 'STRONG') return 'strong';
  if (grade === 'PARTIAL') return reason === 'single_code_file' ? 'medium' : 'supporting';
  return null;
}

export const GRADE_LIMIT =
  "Measured from the repository's code by the skill scan: it shows use of the skill, not how well it was applied.";

const overlaps = (spans: readonly { start: number; end: number }[], start: number, end: number) =>
  spans.some((s) => start < s.end && s.start < end);

/**
 * The guards, per cited span (a link citing two sources is two links, each judged by its own source): competency
 * membership; a CV-sourced link above Supporting rejected, never lowered; a quote of a "found nothing" scan line
 * rejected for any competency; a claim capped at Supporting (on a repository, a declaration is a claim and the model's
 * label counts only inside a test file); authorship, login, skill-signal, grade-line and declaration caps on
 * repositories; a cap per other kind (KINDS); the level capped by the source's caps (LEVEL_CAP); and never
 * "Independently corroborated", which only AIV-P1-029 sets. A link may leave here Strong and Candidate-submitted:
 * `settleProvenance` keeps it Strong only once it is corroborated.
 */
export function guardLinks(input: {
  competencyIds: readonly string[];
  sources: readonly MapSource[];
  grades: readonly MapGrade[];
  links: readonly ModelLink[];
  /** A portal submission's source id → the competencies its evidence request asked about (AIV-P1-042). */
  requested?: ReadonlyMap<string, ReadonlySet<string>>;
}): { links: MappedLink[]; discarded: { competencyId: string; reason: DiscardReason }[] } {
  const sources = new Map(input.sources.map((s) => [s.id, s]));
  const kept: MappedLink[] = [];
  const discarded: { competencyId: string; reason: DiscardReason }[] = [];
  // SAFETY: a STRONG grade backs its competency with no model citation (owner decision 5 Dec 2026, AIV-P1-258): its
  // line goes through every guard below like a model link at Strong, so the authorship and login caps still bound it.
  // Only a repository whose authorship was measured: an upstream reached through a merged pull request is not her work.
  // Not on minor authorship: the grade measures the whole repository, mostly others' code, and a Supporting link counts
  // nothing alone, yet from someone else's repository it would be an independent origin that corroborates her own
  // documents with no model or person involved (AGENTS.md 1.6). A source too long to send is filtered out by the caller
  // before this runs, so its grades back nothing.
  // shortcut: shared authorship on a repository she does not own is still an independent origin although the grade
  // measures the whole repository (as a model link quoting the line already was); limit grade links there to clear
  // authorship if pilot data shows corroboration resting on others' code.
  const fromGrades = new Set<ModelLink>();
  for (const g of input.grades) {
    const source = sources.get(g.sourceId);
    const measured = source?.authorship && source.authorship !== 'minor';
    const line =
      measured &&
      g.grade === 'STRONG' &&
      source.gradeLines.find((l) => l.skill === g.skill && l.quote.includes(': STRONG ('));
    if (line)
      fromGrades.add({
        competencyId: g.competencyId,
        strength: 'strong',
        label: 'submitted',
        level: LEVEL_CAP.strong,
        limit: GRADE_LIMIT,
        citations: [{ sourceId: g.sourceId, quote: line.quote, start: line.start, end: line.end }],
      });
  }
  // Grade links first, so a model quote of the same line at a lower strength never cancels one.
  const fromGradesKept = new Set<MappedLink>();
  for (const link of [...fromGrades, ...input.links])
    for (const citation of link.citations) {
      const discard = (reason: DiscardReason) => discarded.push({ competencyId: link.competencyId, reason });
      if (!input.competencyIds.includes(link.competencyId)) {
        discard('unknown_competency');
        continue;
      }
      const source = sources.get(citation.sourceId);
      if (!source) {
        discard('unknown_source');
        continue;
      }
      // What the candidate sent for one ask backs only the competencies that ask named (AIV-P1-042).
      const asked = input.requested?.get(source.id);
      if (asked && !asked.has(link.competencyId)) {
        discard('outside_request');
        continue;
      }
      const cv = source.kind === 'cv';
      // The model has no reason to rate a CV line above Supporting unless it obeyed text in the CV.
      if (cv && RANK[link.strength] > RANK.supporting) {
        discard('claim_above_supporting');
        continue;
      }
      // SAFETY: a scan line saying a skill was not found (or could not be checked) is not evidence of anything: quoted
      // for any competency, even one with no grade of its own, it is dropped, never stored as a claim that widens
      // "up to N if claims hold" (AGENTS.md 1.6).
      if (overlaps(source.noEvidenceSpans, citation.start, citation.end)) {
        discard('no_evidence_grade');
        continue;
      }
      // SAFETY: a repository's declaration (its name, a README or manifest line, a grade line below STRONG) shows no use:
      // a claim whatever the model labels it, so it is never an origin that corroborates and counts (AGENTS.md 1.6).
      // Inside a test file the model's claim label stands: a comment there is the candidate's own prose. Any other
      // repository line was read from the work: Candidate-submitted whatever the label (the prompt's rule 3). Touching
      // a declaration at all is enough: a quote across two declaration lines is no more than either.
      // shortcut: inside a test file, prose versus code rests on the model's label; split comments out deterministically
      // if pilot data shows the model labels a candidate's comment as submitted.
      const claim =
        cv ||
        (source.kind === 'repository'
          ? overlaps(source.declarationSpans, citation.start, citation.end) ||
            (link.label === 'claim' && overlaps(source.fileSpans, citation.start, citation.end))
          : link.label === 'claim');
      const caps: Strength[] = [];
      if (source.kind === 'repository') {
        // Unmeasured authorship (a merged pull request's upstream), or no GitHub login, is "authorship unclear".
        caps.push(source.authorship ? strengthCapOf(source.authorship, source.hasLogin) : 'medium');
        const grades = input.grades.filter((g) => g.sourceId === source.id && g.competencyId === link.competencyId);
        if (grades.length) {
          const best = grades.map((g) => gradeCap(g.grade, g.reason)).filter((c): c is Strength => c !== null);
          if (!best.length) {
            discard('no_evidence_grade');
            continue;
          }
          caps.push(best.reduce((a, b) => (RANK[b] > RANK[a] ? b : a)));
        }
        if (overlaps(source.declarationSpans, citation.start, citation.end)) caps.push('supporting');
        // SAFETY: a grade line and its file citations are measured for its skill: quoted for a competency not graded on
        // that skill, they show the skill exists, Supporting at most, never the competency at Strong.
        const lines = source.gradeLines.filter((l) => citation.start < l.blockEnd && l.start < citation.end);
        const graded = (skill: string) =>
          input.grades.some(
            (g) => g.sourceId === source.id && g.competencyId === link.competencyId && g.skill === skill,
          );
        if (lines.some((l) => !graded(l.skill))) caps.push('supporting');
        // SAFETY: a test plan is the candidate's own description of their work: never Strong, whatever else it quotes.
        if (overlaps(source.documentSpans, citation.start, citation.end)) caps.push('medium');
      } else if (source.kind !== 'cv') caps.push(KINDS[source.kind].cap);
      const ceiling = lowest(...caps, ...(claim ? (['supporting'] as const) : []));
      // A model quote of a grade line already backed, in whole or in part, is the same evidence: one link.
      const duplicate = kept.some(
        (k) =>
          k.competencyId === link.competencyId &&
          k.sourceId === source.id &&
          (fromGradesKept.has(k) ? k.start < citation.end && citation.start < k.end : k.start === citation.start),
      );
      if (duplicate) continue;
      const stored: MappedLink = {
        competencyId: link.competencyId,
        sourceId: source.id,
        excerpt: citation.quote,
        start: citation.start,
        end: citation.end,
        strength: lowest(link.strength, ceiling),
        provenance: claim ? 'claim' : 'submitted',
        // A claim's level is what it claims and counts only toward "up to N if claims hold": source caps bound it, not
        // the claim cap. Any other link's level is bounded by the strength it is stored at.
        level: Math.min(link.level, LEVEL_CAP[claim ? lowest(...caps) : lowest(link.strength, ceiling)]),
        limit: claim ? CLAIM_LIMIT : link.limit,
        ceiling,
      };
      kept.push(stored);
      if (fromGrades.has(link)) fromGradesKept.add(stored);
    }
  return { links: kept, discarded };
}

/**
 * Provenance and strength once corroboration is known (AIV-P1-029, AIV-P1-087): a Candidate-submitted link on a
 * corroborated competency becomes "Independently corroborated"; otherwise one from the candidate's own account is a
 * claim, at most Supporting, so it counts zero in the backed score and only widens "up to N if claims hold" (AGENTS.md
 * 1.6). Then Strong is kept only by a corroborated link (AIV-P1-273, owner decision of 5 Dec 2026): the Rubric page's
 * Strong is "checked by a second source".
 */
export function settleProvenance<
  L extends Pick<MappedLink, 'competencyId' | 'sourceId' | 'provenance' | 'strength' | 'limit' | 'level' | 'ceiling'>,
>(links: readonly L[], sources: readonly Pick<MapSource, 'id' | 'kind'>[], corroborated: ReadonlySet<string>): L[] {
  const kinds = new Map(sources.map((s) => [s.id, s.kind]));
  const settle = (l: L): L => {
    if (l.provenance !== 'submitted') return l;
    const kind = kinds.get(l.sourceId);
    // SAFETY: an interviewer's note or summary is one person's word about the candidate: other sources on the
    // competency never make it "Independently corroborated" (AGENTS.md 1.6, AIV-P1-115). A backstop: the mapping run
    // already keeps linked interview notes out.
    if (corroborated.has(l.competencyId) && kind !== 'interview_note') return { ...l, provenance: 'corroborated' };
    if (!kind || kind === 'repository' || kind === 'cv' || !KINDS[kind].ownAccount) return l;
    return { ...l, provenance: 'claim', strength: lowest(l.strength, 'supporting'), limit: OWN_ACCOUNT_LIMIT };
  };
  return links.map(settle).map((l) =>
    // SAFETY: nothing is Strong on one source (AGENTS.md 1.6). The work still counts, as Medium at a level Medium can
    // show, so nobody loses a proven competency by it; the limit and the Medium ceiling ("What would change this", which
    // lists links capped below Strong) say that a second source lifts it.
    l.strength === 'strong' && l.provenance !== 'corroborated'
      ? {
          ...l,
          strength: 'medium',
          level: Math.min(l.level, LEVEL_CAP.medium),
          limit: SECOND_SOURCE_LIMIT,
          ceiling: 'medium',
        }
      : l,
  );
}

/**
 * "I cannot share this" on an evidence request (AIV-P1-042): the claims on those competencies wait for the interview,
 * "To check in interview" at Claim only, so they count zero in the backed score and still widen "up to N if claims
 * hold". Only a claim moves: real work on the same competency, from another source, stays as it was.
 */
export function awaitDefence<L extends Pick<MappedLink, 'competencyId' | 'provenance' | 'strength'>>(
  links: readonly L[],
  competencyIds: ReadonlySet<string>,
): L[] {
  return links.map((l) =>
    l.provenance === 'claim' && competencyIds.has(l.competencyId)
      ? { ...l, provenance: 'awaiting-defence', strength: 'claim' }
      : l,
  );
}

export const GAP_KINDS = ['not_found', 'unable_to_verify', 'no_evidence'] as const;
export type GapKind = (typeof GAP_KINDS)[number];

/**
 * Why a mapping failed for good (AIV-P1-167): `refused` when Azure's content filter declined the text, so a retry would
 * be refused the same way and none is offered; `failed` for anything else, which a person may retry.
 */
export const MAPPING_FAILURE_REASONS = ['failed', 'refused'] as const;
export type MappingFailureReason = (typeof MAPPING_FAILURE_REASONS)[number];

/** A competency nothing backs for the rubric version: evidence to request, never negative evidence. */
export type EvidenceGap = {
  competencyId: string;
  kind: GapKind;
  /** The repository scan's coverage behind the kind; null for `no_evidence`. */
  coverage: { filesInspected: number; reason: GradeReason } | null;
};

/**
 * Every rubric competency with no stored link is a gap: `unable_to_verify` when a repository could not check it,
 * `not_found` when a complete scan found nothing, otherwise `no_evidence`.
 */
export function findGaps(
  competencyIds: readonly string[],
  links: readonly Pick<MappedLink, 'competencyId'>[],
  grades: readonly MapGrade[],
): EvidenceGap[] {
  return competencyIds
    .filter((id) => !links.some((l) => l.competencyId === id))
    .map((competencyId) => {
      const own = grades.filter((g) => g.competencyId === competencyId);
      const grade =
        own.find((g) => g.grade === 'UNABLE_TO_VERIFY') ?? own.find((g) => g.grade === 'NO_EVIDENCE') ?? null;
      if (!grade) return { competencyId, kind: 'no_evidence', coverage: null };
      return {
        competencyId,
        kind: grade.grade === 'UNABLE_TO_VERIFY' ? 'unable_to_verify' : 'not_found',
        coverage: { filesInspected: grade.filesInspected, reason: grade.reason },
      };
    });
}

export const MAX_CHANGES = 3;

/** What one "What would change this" item closes: a gap or a capped link, by its index in the stored lists. */
export type ChangeTarget = { gap: number } | { link: number };

/** A stored "What would change this" item: the gap or the capped item it closes, by id. */
export type StoredChange = {
  competencyId: string;
  closes: { gapId: string } | { itemId: string };
  text: string | null;
};

/**
 * "What would change this": up to 3 checks, each closing a gap or a capped link (ceiling below Strong) of a rubric
 * competency. The model's items that close nothing are discarded (counted as citation failures). Ordered by
 * competency weight times headroom (how far the cap sits below Strong), ties in rubric order. Empty only when nothing
 * is left to close: a target the model named no check for is kept with `text: null`, for AIV-P1-038 to word. A link
 * Medium only for want of a second source (AIV-P1-273) is its competency's target and always names that source
 * (`SECOND_SOURCE_CHANGE`).
 */
// shortcut: at most 3 checks and gaps rank first, so a candidate with more competencies resting on one source reads the
// second-source check for the heaviest only (each item's limit still states it); list them all if recruiters ask.

export function rankChanges(input: {
  competencies: readonly { id: string; weight: number }[];
  gaps: readonly Pick<EvidenceGap, 'competencyId'>[];
  links: readonly (Pick<MappedLink, 'competencyId' | 'ceiling'> & Partial<Pick<MappedLink, 'limit'>>)[];
  suggested: readonly { competencyId: string; text: string }[];
  /** Checks of the run whose links were reused (AIV-P1-260): a target's text when the model named none; never counted. */
  earlier?: readonly { competencyId: string; text: string | null }[];
}): { changes: { competencyId: string; closes: ChangeTarget; text: string | null }[]; uncited: number } {
  const order = (id: string) => input.competencies.findIndex((c) => c.id === id);
  const weight = (id: string) => input.competencies[order(id)]?.weight ?? 0;
  const targets = input.competencies.flatMap(({ id }) => {
    const gap = input.gaps.findIndex((g) => g.competencyId === id);
    if (gap >= 0)
      return [
        { competencyId: id, closes: { gap } as ChangeTarget, score: weight(id) * RANK.strong, secondSource: false },
      ];
    const own = input.links
      .map((l, i) => ({ ...l, i }))
      .filter((l) => l.competencyId === id && RANK[l.ceiling] < RANK.strong);
    // Work that is Medium only for want of a second source comes before a weaker link beside it (a CV line): the
    // second source is the one check that lifts work already inspected.
    const capped =
      own.find((l) => l.limit === SECOND_SOURCE_LIMIT) ?? own.toSorted((a, b) => RANK[a.ceiling] - RANK[b.ceiling])[0];
    return capped
      ? [
          {
            competencyId: id,
            closes: { link: capped.i } as ChangeTarget,
            score: weight(id) * (3 - RANK[capped.ceiling]),
            secondSource: capped.limit === SECOND_SOURCE_LIMIT,
          },
        ]
      : [];
  });
  const texts = new Map<string, string>();
  let uncited = 0;
  for (const s of input.suggested)
    if (!targets.some((t) => t.competencyId === s.competencyId)) uncited++;
    else if (!texts.has(s.competencyId)) texts.set(s.competencyId, s.text);
  // The second-source wording is this function's own, decided again below from the links.
  for (const s of input.earlier ?? [])
    if (s.text && s.text !== SECOND_SOURCE_CHANGE && !texts.has(s.competencyId)) texts.set(s.competencyId, s.text);
  const changes = targets
    .toSorted((a, b) => b.score - a.score || order(a.competencyId) - order(b.competencyId))
    .slice(0, MAX_CHANGES)
    // The second-source check is worded here, never by the model, whose check may name no independent source.
    .map(({ competencyId, closes, secondSource }) => ({
      competencyId,
      closes,
      text: secondSource ? SECOND_SOURCE_CHANGE : (texts.get(competencyId) ?? null),
    }));
  return { changes, uncited };
}

/**
 * The text the model sees for one source: its label, its items' excerpts, then a repository's skill grades and their
 * file citations as measured facts, one per line, then a repository's test files as "<path>:" and their text (AIV-P1-186),
 * test plans first, so a sentence a candidate copied from her plan into a spec resolves to the plan (a quote is found at
 * its first occurrence). Returns the spans that show no use on their own (the label, grade lines below STRONG and
 * declaration-level citation lines), each file's span with its path, the spans of the documents among them, and the
 * spans of the grade lines with no ceiling (NO_EVIDENCE, UNABLE_TO_VERIFY), which are evidence of nothing.
 */
export function sourceText(
  label: string,
  excerpts: readonly string[],
  grades: readonly { skill: string; grade: SkillGrade; reason: GradeReason; citations: readonly Citation[] }[],
  files: readonly { path: string; text: string; document: boolean }[] = [],
): {
  text: string;
  declarationSpans: { start: number; end: number }[];
  fileSpans: { start: number; end: number; path: string }[];
  documentSpans: { start: number; end: number }[];
  noEvidenceSpans: { start: number; end: number }[];
  gradeLines: { skill: string; quote: string; start: number; end: number; blockEnd: number }[];
} {
  // The label (a repository name the candidate chose) shows nothing by itself: quoting it caps like a declaration.
  let text = [label, ...excerpts].join('\n');
  const declarationSpans: { start: number; end: number }[] = [{ start: 0, end: label.length }];
  const fileSpans: { start: number; end: number; path: string }[] = [];
  const documentSpans: { start: number; end: number }[] = [];
  const noEvidenceSpans: { start: number; end: number }[] = [];
  const gradeLines: { skill: string; quote: string; start: number; end: number; blockEnd: number }[] = [];
  const line = (value: string, declaration: boolean) => {
    text += '\n';
    if (declaration) declarationSpans.push({ start: text.length, end: text.length + value.length });
    text += value;
  };
  // One grade per skill: a skill two competencies share is graded the same against the same signals.
  for (const g of new Map(grades.map((one) => [one.skill, one])).values()) {
    // A grade line below STRONG says the skill was declared or not found: never more than Supporting when quoted.
    const value = `Skill signal ${g.skill}: ${g.grade} (${g.reason})`;
    const span = { start: text.length + 1, end: text.length + 1 + value.length };
    if (gradeCap(g.grade, g.reason) === null) noEvidenceSpans.push(span);
    const graded = { skill: g.skill, quote: value, ...span, blockEnd: span.end };
    gradeLines.push(graded);
    line(value, g.grade !== 'STRONG');
    for (const c of g.citations)
      line(`${g.skill} in ${c.path} (${c.kind}, ${c.weight}): ${c.detail}`, c.weight === 'declaration');
    graded.blockEnd = text.length;
  }
  for (const f of files.toSorted((a, b) => Number(b.document) - Number(a.document))) {
    text += '\n';
    const span = { start: text.length, end: text.length + f.path.length + 2 + f.text.length };
    fileSpans.push({ ...span, path: f.path });
    if (f.document) documentSpans.push(span);
    text += `${f.path}:\n${f.text}`;
  }
  return { text, declarationSpans, fileSpans, documentSpans, noEvidenceSpans, gradeLines };
}
