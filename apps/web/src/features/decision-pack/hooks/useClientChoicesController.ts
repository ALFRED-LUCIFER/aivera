import type { ClientChoice, ClientResponse } from '@credalent/decisions';
import { useTimeZone } from '@credalent/i18n/react';
import { useState } from 'react';
import { decidedCount, emptyJoin, joinRanges, needsText, type JoinDraft } from '../domain/client.ts';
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
  const timeZone = useTimeZone();
  const [joins, setJoins] = useState<Record<string, JoinDraft>>({});
  const [sentJoins, setSentJoins] = useState<ClientChoicesView['sentJoins']>(() =>
    Object.fromEntries(sent.responses.map((r) => [r.candidateId, { willJoin: r.willJoin, times: r.times }])),
  );
  const [missing, setMissing] = useState<string[]>([]);
  const [asked, setAsked] = useState(false);
  const [sentAt, setSentAt] = useState(sent.respondedAt);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ClientChoicesView['error']>(null);
  // Joining and its times go with Interview only (AIV-P1-282), as UTC ranges from the page's time zone.
  const joining = (id: string) => {
    const join = joins[id] ?? emptyJoin();
    return { willJoin: join.willJoin, times: joinRanges(join, timeZone) };
  };

  return {
    choices,
    feedback,
    onChoose(candidateId, choice) {
      setChoices((c) => ({ ...c, [candidateId]: choice }));
      setMissing((m) => m.filter((id) => id !== candidateId));
    },
    onFeedback: (candidateId, text) => setFeedback((f) => ({ ...f, [candidateId]: text })),
    joins: Object.fromEntries(candidateIds.map((id) => [id, joins[id] ?? emptyJoin()])),
    onJoin: (candidateId, join) => setJoins((j) => ({ ...j, [candidateId]: join })),
    sentJoins,
    missing,
    // Asked for only once a send found it empty, so the field does not scold while it is being written.
    needsText: asked ? needsText(candidateIds, choices, feedback) : [],
    decided: decidedCount(candidateIds, choices, feedback),
    sentAt,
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
        ...(choices[candidateId] === 'interview' && joining(candidateId)),
      }));
      void services
        .sendClientDecisions({ token, responses })
        .then(
          (result) => {
            if (result.status === 'sent') {
              setSentAt(result.respondedAt);
              setSentJoins(
                Object.fromEntries(
                  responses.map((r) => [r.candidateId, { willJoin: r.willJoin ?? false, times: r.times ?? [] }]),
                ),
              );
            } else if (result.status === 'incomplete') setMissing(result.missing);
            else setError(result.status);
          },
          () => setError('failed'),
        )
        .finally(() => setPending(false));
    },
  };
}
