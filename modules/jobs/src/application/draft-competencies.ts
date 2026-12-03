import { draftCompetenciesRequest, draftWithoutProxies, type AiClient, type Citation } from '@credalent/ai';
import { log } from '@credalent/observability';
import { offeredJobTypes, type CatalogueVersion } from '../domain/catalogue.ts';
import { JobError, newSuggestions, rebalanceWeights, roundWeightsToFives, type Competency } from '../domain/job.ts';

// "Draft competencies" (AIV-P1-008, ADR-006): the model drafts the competencies the job description states, and
// suggests up to two it leaves out (AIV-P1-009), each citing the description. Both are suggestions the recruiter keeps,
// edits or removes; nothing is saved here (AIV-P1-010). The prompt and schema are versioned in @credalent/ai, where the
// eval set runs them.

/** A drafted competency, as the rubric stores one, with the description spans it cites (offsets for `EvidenceHighlight`). */
export type DraftedCompetency = Omit<Competency, 'origin'> & { origin: 'from_description'; citations: Citation[] };

/** A competency the description leaves out, with "Why:" it is suggested and the description line that implies it. */
export type SuggestedCompetency = Omit<Competency, 'origin'> & {
  origin: 'suggested_by_aivera';
  why: string;
  citations: Citation[];
};

export type DraftInput = { jobType: string; title: string; description: string };

export type CompetencyDraft = {
  competencies: DraftedCompetency[];
  /** At most two, none named like a drafted competency. */
  suggestions: SuggestedCompetency[];
  /** The description asked for something that is not a skill (a nationality, an age), and it was left out. */
  leftOutNonSkill: boolean;
};

type Answered = Pick<Competency, 'name' | 'evidenceExpected' | 'type'> & {
  weight: number;
  level: number;
  citations: Citation[];
};
const fields = (c: Answered) => ({
  name: c.name,
  evidenceExpected: c.evidenceExpected,
  weightPercent: c.weight,
  levelNeeded: c.level,
  type: c.type,
  citations: c.citations,
});

/**
 * Drafts from the job type, title and description only: no candidate data and nothing else from the workspace reaches
 * the prompt. The job type must be one `catalogue` (the published version) offers, else `JobError('job_type')` before any
 * model call. Throws `@credalent/ai`'s errors: `BudgetExceeded`, `AiUnavailable`, or, when the answer fails its schema or
 * cites nothing twice, `SchemaMismatch`, `UncitedOutput` or `InvalidCitation`. The returned weights total 100, in
 * steps of 5.
 */
export function competencyDrafting(ai: Pick<AiClient, 'generateStructured'>) {
  return {
    async draftCompetencies(
      workspaceId: string,
      input: DraftInput,
      catalogue: CatalogueVersion,
    ): Promise<CompetencyDraft> {
      if (!offeredJobTypes(catalogue).some((t) => t.key === input.jobType)) throw new JobError('job_type');
      const request = draftCompetenciesRequest(input, [
        { id: 'description', kind: 'job_description', text: input.description },
      ]);
      const answer = await ai.generateStructured({
        ...request,
        catalogueVersion: catalogue.version,
        workspaceId,
      });
      // The prompt forbids a proxy (a kind of employer, a school, years on their own); code enforces it too
      // (AIV-P1-152), before the weights are scaled, so the kept ones still total 100.
      const { draft, dropped } = draftWithoutProxies(answer, input.description);
      const { competencies, suggestions, refused } = draft;
      // The count, the task and its prompt only: never a name or a quote (AGENTS.md 1.2).
      if (dropped)
        log.warn(
          {
            'credalent.ai.task': 'jobs.draftCompetencies',
            'credalent.ai.template_version': request.promptVersion,
            'credalent.ai.proxies_dropped': dropped,
          },
          'ai proxy dropped',
        );
      // The model weighs each competency on its own (jobs.draftCompetencies@3). Drafted and suggested ones are scaled
      // together to total 100 by the save's rule, so the draft shows the weights the recruiter would save.
      // A draft with no stated competency and only suggestions is scaled the same way: the suggestions total 100.
      // Then to steps of 5 (AIV-P1-165), so no drafted weight reads more exact than the draft is.
      const weighed = roundWeightsToFives(
        rebalanceWeights<DraftedCompetency | SuggestedCompetency>([
          ...competencies.map((c) => ({ ...fields(c), origin: 'from_description' as const })),
          ...newSuggestions(competencies, suggestions).map((s) => ({
            ...fields(s),
            origin: 'suggested_by_aivera' as const,
            why: s.why,
          })),
        ]),
      );
      return {
        competencies: weighed.filter((c): c is DraftedCompetency => c.origin === 'from_description'),
        suggestions: weighed.filter((c): c is SuggestedCompetency => c.origin === 'suggested_by_aivera'),
        leftOutNonSkill: refused,
      };
    },
  };
}
