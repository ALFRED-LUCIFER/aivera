import type { FollowUpPolicy } from '@credalent/evidence';
import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { useRef, useState } from 'react';
import {
  composeMessage,
  templateAsk,
  type Addressee,
  type DraftPreview,
  type Linked,
  type MessageText,
  type OpenOutcome,
  type PreviewPerson,
  type RequestPreviewView,
} from '../domain/request.ts';
import * as clipboard from '../services/clipboard.ts';
import * as actions from '../services/evidenceRequest.ts';

/** Who a request is for: the candidate's person id and display name. */
export type Candidate = { candidateId: string; name: Addressee['name'] };

/**
 * "Request evidence" for one candidate, or for several selected on the ranking (AIV-P1-036), on one job (AIV-P1-038):
 * opening drafts the message and shows it as a preview;
 * an edit is saved on the draft when the field loses focus; Cancel closes it. Only the preview's Send sends, with the
 * message as shown and the follow-up choice (AIV-P1-039). With sending off, the same confirm creates the request and
 * shows its link and message once to copy; a copied-link request still waiting offers "Make a new link" (AIV-P1-204).
 */
export function useEvidenceRequestController(
  {
    jobId,
    jobTitle,
    canSend,
    policy,
    onSent,
  }: {
    jobId: string;
    jobTitle: string;
    canSend: boolean;
    /** The workspace's follow-up policy (`loadFollowUpPolicy`), stated in the preview as the send stores it. */
    policy: FollowUpPolicy;
    /** After a confirmed send: the ranking clears its selection, as its other bulk actions do. */
    onSent?: () => void;
  },
  services: Pick<
    typeof actions,
    'openEvidenceRequest' | 'saveEvidenceRequestMessage' | 'sendEvidenceRequests' | 'reissueEvidenceRequestLink'
  > &
    typeof clipboard = { ...actions, ...clipboard },
): RequestPreviewView & { onOpen: (candidates: Candidate[]) => Promise<void> } {
  const t = useTranslations('evidenceRequests.message');
  const format = useFormatter();
  const [status, setStatus] = useState<RequestPreviewView['status']>('idle');
  const [people, setPeople] = useState<RequestPreviewView['people']>([]);
  const [skipped, setSkipped] = useState<RequestPreviewView['skipped']>([]);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [opened, setOpened] = useState(0);
  const [followUp, setFollowUp] = useState(true);
  const [sendError, setSendError] = useState<RequestPreviewView['sendError']>(null);
  const [link, setLink] = useState<RequestPreviewView['link']>(null);
  const [copied, setCopied] = useState<RequestPreviewView['copied']>(null);
  // One candidate with no email on file (AIV-P1-286): the preview offers the copied link, as the send then makes.
  const [noEmail, setNoEmail] = useState(false);
  // The copied-link request "Make a new link" replaces.
  const [linkRequestId, setLinkRequestId] = useState<string | null>(null);
  // The text last saved (or first shown) per draft, so leaving an unchanged field saves nothing.
  const kept = useRef(new Map<string, string>());
  // The opening a draft belongs to: one that arrives after Cancel, or after a later opening, is dropped.
  const current = useRef(0);
  // A ref, not state: two presses in one tick both see the state from before, and would race for the same draft.
  const drafting = useRef(false);
  const text: MessageText = (key, values) => t(key, values);
  const toPerson = (draft: DraftPreview, name: string | null): PreviewPerson => {
    const message = composeMessage(text, (items, type) => format.list(items, { type }), { name, jobTitle }, draft);
    kept.current.set(draft.requestId, message);
    return {
      requestId: draft.requestId,
      name,
      message,
      source: draft.saved !== null ? 'saved' : draft.drafted ? 'model' : 'template',
      competencies: draft.claims.length,
      claims: draft.claims,
      listedProfile: draft.listedProfile || null,
      confirmLogin: draft.confirmLogin,
      // As the server checks it: a saved edit may still hold the template's ask (only its greeting changed).
      templateAsk: draft.drafted ? null : templateAsk(text, jobTitle, draft.claims),
    };
  };
  const showLink = ({ path, message, reason }: Omit<Linked, 'status'>) => {
    setCopied(null);
    setLink({ url: services.absoluteUrl(path), message, ...(reason && { reason }) });
    setStatus('linked');
  };

  return {
    jobId,
    status,
    people,
    skipped,
    saved,
    opened,
    canSend: canSend && !noEmail,
    followUp,
    policy,
    sendError,
    link,
    copied,
    async onOpen(candidates) {
      if (drafting.current) return;
      drafting.current = true;
      setStatus('drafting');
      setSaved(null);
      setFollowUp(true);
      setSendError(null);
      setLink(null);
      setNoEmail(false);
      setOpened((n) => n + 1);
      const at = ++current.current;
      setSkipped([]);
      // One draft per candidate. shortcut: one server action per person, which the router runs one after another, each
      // maybe waiting on the model; the ranking caps a bulk request at MAX_REQUEST. Move to one batch action, or a
      // worker, if recruiters need more at a time.
      const outcomes = await Promise.all(
        candidates.map(({ candidateId }) =>
          services.openEvidenceRequest({ candidateId, jobId }).catch((): OpenOutcome => ({ status: 'failed' })),
        ),
      ).finally(() => {
        // Only the current opening releases the guard: one cancelled earlier must not free a newer one still drafting.
        if (at === current.current) drafting.current = false;
      });
      if (at !== current.current) return;
      const [outcome] = outcomes;
      if (!outcome) return setStatus('idle');
      if (candidates.length > 1) {
        // Several: the preview holds each ready draft; anyone else is left out, and the preview names them and why.
        const ready = outcomes.flatMap((o, i) =>
          o.status === 'ready' ? [toPerson(o.draft, candidates[i]?.name ?? null)] : [],
        );
        if (ready.length === 0) return setStatus(outcomes.some((o) => o.status === 'failed') ? 'failed' : 'nothing');
        setSkipped(
          outcomes.flatMap((o, i) =>
            o.status === 'ready' ? [] : [{ name: candidates[i]?.name ?? null, outcome: o.status }],
          ),
        );
        setPeople(ready);
        return setStatus('ready');
      }
      const name = candidates[0]?.name ?? null;
      if (outcome.status === 'linkSent') {
        setLinkRequestId(outcome.requestId);
        // Who the new link is for: its preview and panel name them.
        setPeople([
          {
            requestId: outcome.requestId,
            name,
            message: '',
            source: 'saved',
            competencies: 0,
            claims: [],
            listedProfile: null,
            // A waiting link request: only its new link is shown, so none of its items is listed.
            confirmLogin: false,
            templateAsk: null,
          },
        ]);
      }
      if (outcome.status !== 'ready') return setStatus(outcome.status);
      setNoEmail(outcome.draft.noEmail === true);
      setPeople([toPerson(outcome.draft, name)]);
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
    onListedProfileChange: (requestId, included) =>
      setPeople((all) => all.map((p) => (p.requestId === requestId ? { ...p, listedProfile: included } : p))),
    async onSend() {
      setSendError(null);
      const requests = people.map(({ requestId, message, listedProfile }) => ({
        requestId,
        message,
        ...(listedProfile === false && { withoutListedProfile: true }),
      }));
      const outcome = await services
        .sendEvidenceRequests({ requests, followUp })
        .catch(() => ({ status: 'failed' as const }));
      if (outcome.status === 'sent') {
        onSent?.();
        return setStatus('sent');
      }
      if (outcome.status === 'linked') return showLink(outcome);
      setSendError(outcome.status);
      // The preview shows why, and Send can be pressed again.
      throw new Error(outcome.status);
    },
    onReissuePreview: () => setStatus('reissue'),
    async onReissue() {
      if (!linkRequestId) throw new Error('failed');
      const outcome = await services
        .reissueEvidenceRequestLink({ requestId: linkRequestId })
        .catch(() => ({ status: 'failed' as const }));
      if (outcome.status !== 'linked') throw new Error(outcome.status);
      showLink(outcome);
    },
    async onCopy(what) {
      if (!link) return;
      const done = await services.copyText(what === 'link' ? link.url : link.message).then(
        () => what,
        () => 'failed' as const,
      );
      setCopied(done);
    },
    onCancel() {
      current.current++;
      // A draft still on its way is dropped when it lands, so the next press may open again at once.
      drafting.current = false;
      setLink(null);
      setStatus('idle');
    },
  };
}
