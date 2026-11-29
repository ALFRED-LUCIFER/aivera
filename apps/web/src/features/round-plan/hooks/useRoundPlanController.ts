import type { PlanRound } from '@credalent/interviews';
import { useState, useTransition } from 'react';
import {
  blankRound,
  canAdd,
  moveRound,
  type RoundPlanData,
  type RoundPlanView,
  type SaveOutcome,
} from '../domain/roundPlan.ts';
import { saveRoundPlan } from '../services/saveRoundPlan.ts';

/** The round plan editor (AIV-P2-096): the rounds as edited, saved together. Nothing is stored until "Save rounds". */
export function useRoundPlanController(data: RoundPlanData): RoundPlanView {
  const [rounds, setRounds] = useState(data.rounds);
  const [outcome, setOutcome] = useState<SaveOutcome | null>(null);
  const [saving, start] = useTransition();
  const change = (next: PlanRound[]) => {
    setRounds(next);
    setOutcome(null);
  };
  const update = (index: number, patch: Partial<PlanRound>) =>
    change(rounds.map((round, i) => (i === index ? { ...round, ...patch } : round)));
  const all = data.competencies?.map((c) => c.id) ?? [];
  return {
    ...data,
    rounds,
    canAdd: data.canEdit && canAdd(rounds),
    saving,
    outcome,
    onAdd: () => change([...rounds, blankRound()]),
    onRemove: (index) => change(rounds.filter((_, i) => i !== index)),
    onMove: (index, to) => change(moveRound(rounds, index, to)),
    onName: (index, name) => update(index, { name }),
    onFormat: (index, format) => update(index, { format }),
    // "Chosen" starts from every competency of the rubric; unticking them all leaves a round that rates none.
    onTests: (index, tests) =>
      update(index, { competencyIds: tests === 'gaps' ? null : tests === 'chosen' ? all : [] }),
    onToggle: (index, competencyId, on) => {
      const ids = rounds[index]?.competencyIds ?? [];
      update(index, { competencyIds: on ? [...ids, competencyId] : ids.filter((id) => id !== competencyId) });
    },
    onSave: () =>
      start(async () => {
        setOutcome(await saveRoundPlan(data.jobId, rounds));
      }),
  };
}
