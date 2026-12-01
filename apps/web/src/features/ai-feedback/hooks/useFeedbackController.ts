import { useState } from 'react';
import type { AskedVerdict, FeedbackTarget, FeedbackView } from '../domain/feedback.ts';
import * as actions from '../services/recordFeedback.ts';

type State = Pick<FeedbackView, 'asking' | 'reason' | 'pending' | 'recorded' | 'failed'>;
const IDLE: State = { asking: null, reason: '', pending: false, recorded: false, failed: false };
const keyOf = (t: FeedbackTarget) => `${t.subjectKind}:${t.subjectId}`;

/**
 * "Helpful", "Not helpful" and "Correct…" beside each AI output of one page area (AIV-P1-126): one controller for the
 * area, one view per output (`view(target)`). "Helpful" records at once; the other two ask for a reason first. Nothing
 * on the page changes after a verdict but its "Thanks" line: no score, rank or text moves.
 */
export function useFeedbackController(services: Pick<typeof actions, 'recordFeedback'> = actions) {
  const [states, setStates] = useState<Record<string, State>>({});
  const patch = (key: string, next: Partial<State>) =>
    setStates((all) => ({ ...all, [key]: { ...IDLE, ...all[key], ...next } }));

  const send = async (target: FeedbackTarget, verdict: 'helpful' | AskedVerdict, reasonCode: string | null) => {
    const key = keyOf(target);
    patch(key, { pending: true, failed: false, recorded: false });
    // A throw (the network) reads as a failure, never the error page.
    const result = await services
      .recordFeedback({ ...target, verdict, reasonCode })
      .catch(() => ({ ok: false }) as const);
    patch(key, result.ok ? { ...IDLE, recorded: true } : { pending: false, failed: true });
  };

  return (target: FeedbackTarget): FeedbackView => {
    const key = keyOf(target);
    const state = states[key] ?? IDLE;
    return {
      kind: target.subjectKind,
      ...state,
      onHelpful: () => !state.pending && void send(target, 'helpful', null),
      onAsk: (verdict) => patch(key, { asking: state.asking === verdict ? null : verdict, recorded: false }),
      onReasonChange: (reason) => patch(key, { reason }),
      onSend: () => {
        if (state.pending || !state.asking || !state.reason) return;
        void send(target, state.asking, state.reason);
      },
    };
  };
}
