import { MAX_ROUNDS, type PlanRound, type RoundFormat, type RoundPlanView as PlanSource } from '@credalent/interviews';

export type CompetencyOption = { id: string; name: string };

/** A job's interview rounds, or the workspace default, as the editor shows them (AIV-P2-096). */
export type RoundPlanData = {
  /** Null: the workspace default. */
  jobId: string | null;
  rounds: PlanRound[];
  source: PlanSource['source'];
  /** The job's approved rubric, to choose a round's competencies from; null for the default or no approved rubric. */
  competencies: CompetencyOption[] | null;
  canEdit: boolean;
};

export type SaveOutcome = 'saved' | 'round_in_use' | 'competency_not_in_rubric' | 'invalid' | 'forbidden';

/** What a round tests: the candidate's evidence gaps (no list), chosen competencies, or none (a screen). */
export type Tests = 'gaps' | 'chosen' | 'none';

export const testsOf = ({ competencyIds }: Pick<PlanRound, 'competencyIds'>, choosable: boolean): Tests =>
  competencyIds === null ? 'gaps' : choosable && competencyIds.length > 0 ? 'chosen' : 'none';

export const blankRound = (): PlanRound => ({ name: null, format: 'video_call', competencyIds: null });

export const canAdd = (rounds: readonly PlanRound[]) => rounds.length < MAX_ROUNDS;

/** The rounds with round `from` moved to `to`; unchanged when `to` is outside the plan. */
export function moveRound(rounds: readonly PlanRound[], from: number, to: number): PlanRound[] {
  if (to < 0 || to >= rounds.length) return [...rounds];
  const next = [...rounds];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  return next;
}

/** The editor's view model: the rounds as edited and what each control does (`useRoundPlanController`). */
export type RoundPlanView = Omit<RoundPlanData, 'rounds'> & {
  rounds: PlanRound[];
  canAdd: boolean;
  saving: boolean;
  /** The last save's outcome; null before a save, and again after any change. */
  outcome: SaveOutcome | null;
  onAdd: () => void;
  onRemove: (index: number) => void;
  onMove: (index: number, to: number) => void;
  onName: (index: number, name: string) => void;
  onFormat: (index: number, format: RoundFormat) => void;
  onTests: (index: number, tests: Tests) => void;
  onToggle: (index: number, competencyId: string, on: boolean) => void;
  onSave: () => void;
};
