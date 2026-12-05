import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  copyToEmptyReasons,
  ownerAnswers,
  undecided,
  unreasoned,
  type DecisionValue,
  type PackPage,
  type RecordView,
  type ShareSummaryLike,
} from '../domain/pack.ts';
import * as actions from '../services/recordDecisions.ts';

/**
 * "Record the decision" on the pack (AIV-P2-012): the recruiter's choice per member, at first the hiring owner's answer
 * where they gave one (AIV-P1-282) and otherwise none (Credalent's recommendation decides nothing), then "Record decisions" checks every member has one and opens the preview, where
 * each member has their own required reason (AIV-P1-272); an optional starting reason is copied into the empty ones
 * only on "Copy to each reason". Confirm is the only thing that writes. A refused or failed record keeps the preview
 * and the reasons so the person can try again; once recorded the choices are read-only at once, and the page is read
 * again. The reasons live in this state only: never in a URL or the browser's storage (AGENTS.md 1.2).
 */
export function useRecordDecisionsController(
  { packId, members }: Pick<PackPage, 'packId' | 'members'>,
  services: Pick<typeof actions, 'recordDecisions'> = actions,
  /** The pack's client links, newest first: Record decisions starts from the hiring owner's answers (AIV-P1-282). */
  links: readonly ShareSummaryLike[] = [],
): RecordView {
  const router = useRouter();
  const [owner] = useState(() => ownerAnswers(links));
  const [choices, setChoices] = useState<Record<string, DecisionValue>>(owner.choices);
  const [checked, setChecked] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState('');
  const [error, setError] = useState<RecordView['error']>(null);
  const [recordedAt, setRecordedAt] = useState<Date | null>(null);
  // A reason's error waits for the person: a confirm with it missing.
  const [reasonsChecked, setReasonsChecked] = useState(false);
  const [focusReason, setFocusReason] = useState<string | null>(null);
  const missing = checked ? undecided(members, choices) : [];

  return {
    choices,
    ownerChose: owner.said,
    onChoose: (candidateId, decision) => setChoices((now) => ({ ...now, [candidateId]: decision })),
    missing,
    onRecord() {
      setChecked(true);
      setError(null);
      setReasonsChecked(false);
      setFocusReason(null);
      setPreviewing(undecided(members, choices).length === 0);
    },
    previewing,
    reasons,
    onReasonChange(candidateId, reason) {
      setReasons((now) => ({ ...now, [candidateId]: reason }));
      setFocusReason(null);
    },
    starting,
    onStartingChange: setStarting,
    onCopy: () =>
      setReasons((now) =>
        copyToEmptyReasons(
          now,
          members.map((m) => m.candidateId),
          starting,
        ),
      ),
    unreasoned: reasonsChecked ? unreasoned(members, reasons) : [],
    focusReason,
    error,
    recordedAt,
    async onConfirm() {
      const [first] = unreasoned(members, reasons);
      if (first) {
        setReasonsChecked(true);
        setFocusReason(first);
        return false;
      }
      const result = await services.recordDecisions({
        packId,
        decisions: members.map((m) => ({
          candidateId: m.candidateId,
          decision: choices[m.candidateId],
          reason: reasons[m.candidateId],
        })),
      });
      if (!result.ok) {
        setError(result.error === 'decided' ? 'decided' : 'failed');
        // Rejecting shows the card's "Nothing was recorded" message and keeps the preview open.
        throw new Error(result.error);
      }
      setPreviewing(false);
      setRecordedAt(result.decidedAt);
      router.refresh();
      return true;
    },
    onCancel: () => setPreviewing(false),
  };
}
