import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { useRef, useState } from 'react';
import {
  composeMessage,
  templateAsk,
  type Addressee,
  type MessageText,
  type OpenOutcome,
  type RequestPreviewView,
} from '../domain/request.ts';
import * as actions from '../services/evidenceRequest.ts';

/**
 * "Request evidence" for one candidate on one job (AIV-P1-038): opening drafts the message and shows it as a preview;
 * an edit is saved on the draft when the field loses focus; Cancel closes it. Only the preview's Send sends, with the
 * message as shown and the follow-up choice (AIV-P1-039).
 */
export function useEvidenceRequestController(
  { candidateId, jobId, canSend, ...addressee }: { candidateId: string; jobId: string; canSend: boolean } & Addressee,
  services: Pick<
    typeof actions,
    'openEvidenceRequest' | 'saveEvidenceRequestMessage' | 'sendEvidenceRequests'
  > = actions,
): RequestPreviewView & { onOpen: () => Promise<void> } {
  const t = useTranslations('evidenceRequests.message');
  const format = useFormatter();
  const [status, setStatus] = useState<RequestPreviewView['status']>('idle');
  const [people, setPeople] = useState<RequestPreviewView['people']>([]);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [opened, setOpened] = useState(0);
  const [followUp, setFollowUp] = useState(true);
  const [sendError, setSendError] = useState<RequestPreviewView['sendError']>(null);
  // The text last saved (or first shown) per draft, so leaving an unchanged field saves nothing.
  const kept = useRef(new Map<string, string>());
  // The opening a draft belongs to: one that arrives after Cancel, or after a later opening, is dropped.
  const current = useRef(0);
  // A ref, not state: two presses in one tick both see the state from before, and would race for the same draft.
  const drafting = useRef(false);
  const text: MessageText = (key, values) => t(key, values);

  return {
    jobId,
    status,
    people,
    saved,
    opened,
    canSend,
    followUp,
    sendError,
    async onOpen() {
      if (drafting.current) return;
      drafting.current = true;
      setStatus('drafting');
      setSaved(null);
      setFollowUp(true);
      setSendError(null);
      setOpened((n) => n + 1);
      const at = ++current.current;
      const outcome = await services
        .openEvidenceRequest({ candidateId, jobId })
        .catch((): OpenOutcome => ({ status: 'failed' }))
        .finally(() => {
          drafting.current = false;
        });
      if (at !== current.current) return;
      if (outcome.status !== 'ready') return setStatus(outcome.status);
      const { draft } = outcome;
      const message = composeMessage(text, (items, type) => format.list(items, { type }), addressee, draft);
      kept.current.set(draft.requestId, message);
      setPeople([
        {
          requestId: draft.requestId,
          name: addressee.name,
          message,
          source: draft.saved !== null ? 'saved' : draft.drafted ? 'model' : 'template',
          competencies: draft.claims.length,
          // As the server checks it: a saved edit may still hold the template's ask (only its greeting changed).
          templateAsk: draft.drafted ? null : templateAsk(text, addressee.jobTitle, draft.claims),
        },
      ]);
      setStatus('ready');
    },
    onMessageChange: (requestId, message) =>
      setPeople((all) => all.map((p) => (p.requestId === requestId ? { ...p, message } : p))),
    async onMessageBlur(requestId) {
      const message = people.find((p) => p.requestId === requestId)?.message;
      if (message === undefined || message.trim() === '' || message === kept.current.get(requestId)) return;
      const { ok } = await services.saveEvidenceRequestMessage({ requestId, message }).catch(() => ({ ok: false }));
      if (ok) kept.current.set(requestId, message);
      setSaved(ok);
    },
    onFollowUpChange: setFollowUp,
    async onSend() {
      setSendError(null);
      const requests = people.map(({ requestId, message }) => ({ requestId, message }));
      const outcome = await services
        .sendEvidenceRequests({ requests, followUp })
        .catch(() => ({ status: 'failed' as const }));
      if (outcome.status === 'sent') return setStatus('sent');
      setSendError(outcome.status);
      // The preview shows why, and Send can be pressed again.
      throw new Error(outcome.status);
    },
    onCancel() {
      current.current++;
      setStatus('idle');
    },
  };
}
