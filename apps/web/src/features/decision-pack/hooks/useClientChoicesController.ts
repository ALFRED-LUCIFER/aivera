import type { ClientChoice, ClientResponse } from '@credalent/decisions';
import { useState } from 'react';
import { decidedCount, needsText } from '../domain/client.ts';
import type { ClientChoicesView } from '../domain/pack.ts';
import * as actions from '../services/clientDecisions.ts';

/**
 * The client's answer per candidate on the shortlist (AIV-P2-014; AIV-P1-269: Interview, Not now or Question, a Question
 * with its text). "Send my answers" needs an answer for everyone and a Question's text, names who has none, and sends
 * once; after that the page is read-only. An answer changes nothing by itself: the recruiter acts on it.
 */
export function useClientChoicesController(
  token: string,
  candidateIds: readonly string[],
  sent: { respondedAt: Date | null; responses: ClientResponse[] },
  services = actions,
): ClientChoicesView {
  const [choices, setChoices] = useState<Record<string, ClientChoice | undefined>>(() =>
    Object.fromEntries(sent.responses.map((r) => [r.candidateId, r.choice])),
  );
  const [feedback, setFeedback] = useState<Record<string, string>>(() =>
    Object.fromEntries(sent.responses.map((r) => [r.candidateId, r.feedback ?? ''])),
  );
  const [missing, setMissing] = useState<string[]>([]);
  const [asked, setAsked] = useState(false);
  const [sentAt, setSentAt] = useState(sent.respondedAt);
  const [justSent, setJustSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ClientChoicesView['error']>(null);

  return {
    choices,
    feedback,
    onChoose(candidateId, choice) {
      setChoices((c) => ({ ...c, [candidateId]: choice }));
      setMissing((m) => m.filter((id) => id !== candidateId));
    },
    onFeedback: (candidateId, text) => setFeedback((f) => ({ ...f, [candidateId]: text })),
    missing,
    // Asked for only once a send found it empty, so the field does not scold while it is being written.
    needsText: asked ? needsText(candidateIds, choices, feedback) : [],
    decided: decidedCount(candidateIds, choices, feedback),
    sentAt,
    justSent,
    pending,
    error,
    onSend() {
      if (pending || sentAt) return;
      const unchosen = candidateIds.filter((id) => !choices[id]);
      setMissing(unchosen);
      setAsked(true);
      setError(null);
      if (unchosen.length > 0 || needsText(candidateIds, choices, feedback).length > 0) return;
      setPending(true);
      const responses = candidateIds.map((candidateId) => ({
        candidateId,
        choice: choices[candidateId] as ClientChoice,
        // Only a Question carries text: what was typed before choosing another answer is not sent.
        ...(choices[candidateId] === 'question' && { feedback: feedback[candidateId] }),
      }));
      void services
        .sendClientDecisions({ token, responses })
        .then(
          (result) => {
            if (result.status === 'sent') {
              setSentAt(result.respondedAt);
              setJustSent(true);
            } else if (result.status === 'incomplete') setMissing(result.missing);
            else setError(result.status);
          },
          () => setError('failed'),
        )
        .finally(() => setPending(false));
    },
  };
}
