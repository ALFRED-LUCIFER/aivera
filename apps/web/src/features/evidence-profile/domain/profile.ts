import type { ExplanationStatement, RankingRow } from '@credalent/assessment';
import type { ListedProfile } from '@credalent/evidence';
import type { Stage } from '@credalent/intake';
import type { Glance } from '@/features/ranking/domain/glance.ts';
import type { CvFacts } from './cvFacts.ts';
import type { CvView } from './cvStatus.ts';
import type { EvidenceCard, SourceNoteView } from './evidenceCards.ts';
import type { NeedRow } from './needs.ts';

/** The profile's address: opaque ids only (AGENTS.md 1.2). The job is required: a profile is always for one job. */
export const profileHref = (candidateId: string, jobId: string) => `/app/candidates/${candidateId}?job=${jobId}`;

/** The element id of a cited item on its evidence card, which a cited phrase in "Why they are ranked here" scrolls to. */
export const evidenceAnchor = (itemId: string) => `evidence-${itemId}`;

/** The element id of a competency's evidence card, which a cell of the job's evidence by competency opens (AIV-P1-105). */
export const competencyAnchor = (competencyId: string) => `competency-${competencyId}`;

/**
 * The profile's sections, in page order: each id is its heading's element id, which "On this page" links to and moves
 * focus to (AIV-P1-165 §11).
 */
export const SECTIONS = ['questions', 'skills', 'evidence', 'detail', 'needs', 'history', 'notes', 'roles'] as const;

/** How the candidate fits the job: nothing is assessed before a rubric is approved, and not everyone is scored yet. */
export type Fit =
  | { status: 'awaiting_rubric' }
  | { status: 'not_scored' }
  | ({ status: 'scored' } & Pick<
      RankingRow,
      'rank' | 'backedScore' | 'upperBound' | 'meetsNeed' | 'competencyCount'
    > & {
        /** How many candidates the job's ranking lists: "rank 1 of N". */
        ranked: number;
        /** Competencies whose claimed level is above the proven one: "if their two open claims hold". */
        openClaims: number;
        /** The one status line, the same as on the candidate's ranking row (AIV-P1-256). */
        glance?: Glance;
      });

/** The top of the candidate evidence profile (AIV-P1-043) as the page hands it to the browser: plain data. */
export type ProfileData = {
  jobId: string;
  jobTitle: string;
  /** The agency client the job is for (AIV-P1-264's header), for admins and recruiters; null otherwise. */
  client: string | null;
  /** Null only if the person record is gone. */
  name: string | null;
  stage: Stage;
  fit: Fit;
  /** The snapshot the fit and "Why" come from, which their AI feedback names (AIV-P1-126); null when not scored. */
  resultId: string | null;
  /** Whether this member may mark AI output helpful or correct it (not interviewers, AIV-P1-126); the server decides. */
  canRateAi: boolean;
  /** "Why they are ranked here" (AIV-P1-033); null when there is no result on the approved rubric version. */
  explanation: { source: 'ai' | 'template'; statements: ExplanationStatement[] } | null;
  /** "Competency by competency" (AIV-P1-045), heaviest first; empty with no result on the approved rubric version. */
  competencies: EvidenceCard[];
  /** "Against what the job needs" (AIV-P1-044), in the cards' order; empty with no result on the approved version. */
  needs: NeedRow[];
  /** "Unusual content in this source" notes on the candidate's sources; admins and recruiters only. */
  notes: SourceNoteView[];
  /**
   * What the CV itself says, above the status line (AIV-P1-256): the current position and the statements this job
   * does not score. Null when not scored or the CV gives none. CV statements, never verified.
   */
  cvFacts: CvFacts | null;
  /** Not scored yet: where the CV is, and "Try again" where a person can act (AIV-P1-165 §7, AIV-P1-134). */
  cv: CvView | null;
  /**
   * The CV's file name while no name is read from it (admins and recruiters): shown in place of "Unnamed applicant",
   * on screen only (AGENTS.md 1.2).
   */
  fileName: string | null;
  /** Whether this member may correct the candidate's name (admins and recruiters, AIV-P1-165 §8); the server decides. */
  canRename: boolean;
  /** Whether this member may request evidence (admins and recruiters, AIV-P1-038); the server decides. */
  canRequestEvidence: boolean;
  /** Lines of the CV the newest mapping could not cite, so did not map (AIV-P1-156): a count, never the lines. */
  uncitedLinkCount: number;
  /**
   * GitHub profiles the CV lists that could not be read (AIV-P1-179): claims, counting zero. The login is shown on
   * this page only (AGENTS.md 1.2), and null for a job-scoped member, who sees summaries, not the CV's details (1.9).
   */
  listedProfiles: (Omit<ListedProfile, 'login'> & { login: string | null })[];
};
