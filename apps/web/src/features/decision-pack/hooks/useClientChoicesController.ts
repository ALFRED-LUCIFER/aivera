import type { ClientChoice, ClientResponse } from '@credalent/decisions';
import { useState } from 'react';
import type { ClientChoicesView } from '../domain/pack.ts';
import * as actions from '../services/clientDecisions.ts';

/**
 * The client's Interview, Hold or Pass and feedback per candidate on the shortlist (AIV-P2-014). "Send decisions to the
 * recruiter" needs a choice for everyone, names who has none, and sends once; after that the page is read-only.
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
    sentAt,
    justSent,
    pending,
    error,
    onSend() {
      if (pending || sentAt) return;
      const unchosen = candidateIds.filter((id) => !choices[id]);
      setMissing(unchosen);
      setError(null);
      if (unchosen.length > 0) return;
      setPending(true);
      const responses = candidateIds.map((candidateId) => ({
        candidateId,
        choice: choices[candidateId] as ClientChoice,
        ...(feedback[candidateId]?.trim() && { feedback: feedback[candidateId] }),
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
