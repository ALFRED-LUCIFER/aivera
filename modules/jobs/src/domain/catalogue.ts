// The catalogue as stored in the database (ADR-013): one version covers job types, regions, packs and hints.
import { z } from 'zod';

export const CATALOGUE_STATUSES = ['draft', 'published'] as const;
export type CatalogueStatus = (typeof CATALOGUE_STATUSES)[number];

/** Label text per locale: `en` required, `ar` optional until the recruiter app ships in Arabic (ADR-013 point 10). */
export type Labels = { readonly en: string; readonly ar?: string };

/**
 * What levels 1, 3 and 5 of a competency look like in code (AIV-P1-190): short statements a reader can check in a
 * repository, the basis a code reading, a code question or a test run is judged against.
 */
export type CodeAnchors = {
  readonly 1: readonly string[];
  readonly 3: readonly string[];
  readonly 5: readonly string[];
};

/** A rubric competency's code anchors, by its opaque id (AIV-P1-190). */
export type CompetencyCodeAnchors = {
  readonly competencyId: string;
  readonly name: string;
  readonly anchors: CodeAnchors;
};

const statements = z.array(z.string().trim().min(1).max(200)).min(1);
export const codeAnchorsSchema = z.strictObject({ 1: statements, 3: statements, 5: statements });

export type CatalogueJobType = {
  readonly key: string;
  readonly label: Labels;
  readonly evidence: Labels;
  readonly starterCompetencies: readonly string[];
  /** Code anchors per starter competency, by its name; empty for most job types. */
  readonly codeAnchors: Readonly<Record<string, CodeAnchors>>;
  readonly retired: boolean;
};

export type CatalogueRegion = { readonly key: string; readonly label: Labels; readonly retired: boolean };

export type CatalogueCompetency = {
  readonly name: string;
  readonly meaning: string;
  readonly evidence: string;
  readonly levels: { readonly 1: string; readonly 3: string; readonly 5: string };
  readonly appliesTo: readonly string[];
  readonly core: readonly string[];
  readonly levelNeeded: number;
  readonly type: 'desirable';
  readonly retired: boolean;
};

export type CatalogueHint = Omit<CatalogueCompetency, 'core'> & { readonly region: string };

export type CataloguePack = {
  readonly key: string;
  readonly label: Labels;
  readonly retired: boolean;
  readonly competencies: readonly CatalogueCompetency[];
  readonly hints: readonly CatalogueHint[];
};

/** Every entry, retired ones flagged, each list in catalogue order. */
export type CatalogueVersion = {
  readonly version: number;
  readonly status: CatalogueStatus;
  readonly publishedAt: Date | null;
  readonly publishedBy: string | null;
  readonly reason: string | null;
  readonly jobTypes: readonly CatalogueJobType[];
  readonly regions: readonly CatalogueRegion[];
  readonly packs: readonly CataloguePack[];
};

/** A version's entries without who published it and why: what a recruiter's page needs. */
export type CatalogueContent = Pick<CatalogueVersion, 'version' | 'jobTypes' | 'regions' | 'packs'>;

/** A catalogue key (ADR-013 point 5), as the database's key format check has it. */
export const CATALOGUE_KEY = /^[a-z][a-z0-9_]{2,47}$/;

/** The job types Add a job and the sign-up pickers offer: every one not retired, in catalogue order. */
export const offeredJobTypes = (catalogue: CatalogueContent) => catalogue.jobTypes.filter((t) => !t.retired);

/**
 * A job type's name, retired ones too (an old job keeps its label); the key itself only for a key no version has.
 * shortcut: English only; pick the viewer's locale when the recruiter app ships in Arabic (AIV-P5-009).
 */
export const jobTypeLabel = (catalogue: CatalogueContent, key: string): string =>
  catalogue.jobTypes.find((t) => t.key === key)?.label.en ?? key;

/** A competency name compared without case or extra spaces, so the same skill is never listed twice. */
export const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** One pack as one job type sees it: default suggestions, the rest of the pack, and regional hints in region order. */
export type PackForJobType = {
  readonly key: string;
  readonly label: Labels;
  readonly core: readonly CatalogueCompetency[];
  readonly more: readonly CatalogueCompetency[];
  readonly hints: readonly CatalogueHint[];
};

/**
 * The pack as one job type sees it, leaving out anything retired; null for an unknown or retired pack. A job type the
 * pack does not cover gets empty lists.
 */
export function packForJobType(catalogue: CatalogueContent, key: string, jobType: string): PackForJobType | null {
  const pack = catalogue.packs.find((p) => p.key === key && !p.retired);
  if (!pack) return null;
  const regions = new Set(catalogue.regions.filter((r) => !r.retired).map((r) => r.key));
  const applies = pack.competencies.filter((c) => !c.retired && c.appliesTo.includes(jobType));
  return {
    key,
    label: pack.label,
    core: applies.filter((c) => c.core.includes(jobType)),
    more: applies.filter((c) => !c.core.includes(jobType)),
    hints: pack.hints.filter((h) => !h.retired && regions.has(h.region) && h.appliesTo.includes(jobType)),
  };
}

/**
 * Whether a competency is named as one of the catalogue's regional hints, retired ones too, without case or extra spaces.
 * shortcut: a hint the recruiter renamed is no longer recognised; store the hint's region if a rubric editor shows that
 * renaming is used to make one mandatory.
 */
export const isRegionalHint = (catalogue: CatalogueContent, name: string): boolean =>
  catalogue.packs.some((p) => p.hints.some((h) => nameKey(h.name) === nameKey(name)));

/** Whether every job type's code anchors name one of its starters and hold levels 1, 3 and 5 (checked at publish). */
export const validCodeAnchors = (jobTypes: readonly CatalogueJobType[]): boolean =>
  jobTypes.every((t) =>
    Object.entries(t.codeAnchors).every(
      ([name, anchors]) =>
        t.starterCompetencies.some((s) => nameKey(s) === nameKey(name)) && codeAnchorsSchema.safeParse(anchors).success,
    ),
  );

/**
 * The code anchors of a rubric competency: those its job type gives a starter of that name, in the catalogue version
 * the rubric was seeded from; null when there are none (a competency the recruiter named otherwise, most job types).
 */
export const codeAnchorsOf = (jobType: CatalogueJobType | undefined, name: string): CodeAnchors | null =>
  Object.entries(jobType?.codeAnchors ?? {}).find(([n]) => nameKey(n) === nameKey(name))?.[1] ?? null;
