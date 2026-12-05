import type { CandidateRow, CandidateScore } from '@/features/ranking/domain/ranking.ts';
import { scored, suggestion, type Suggestion } from '@/features/ranking/domain/simple.ts';

// AIV-P1-264: the candidate's page in Simple mode (board S.4), on Simple mode's shared rules (AIV-P1-263). Pure.

/** The suggestion line's key: the top pick's "Interview" line says it is the strongest match. */
type SuggestionLine = Suggestion | 'interviewTop';

export const suggestionLine = (
  score: Pick<CandidateScore, 'backedScore' | 'verifiedScore'>,
  isTopPick: boolean,
): SuggestionLine => {
  const bucket = suggestion(score);
  return bucket === 'interview' && isTopPick ? 'interviewTop' : bucket;
};

/** "Ask in the interview": the two weakest areas, the result's gaps heaviest first, as the ranking names them. */
export const weakestTwo = (investigate: readonly string[]) => investigate.slice(0, 2);

/** "Compare with #2 and #3": the two highest-ranked other assessed candidates, in the ranking's order. */
export const compareWith = (rows: readonly CandidateRow[], personId: string) =>
  scored(rows)
    .filter((row) => row.personId !== personId)
    .slice(0, 2);
