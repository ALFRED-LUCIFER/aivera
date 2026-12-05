import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { NOTE_MAX, RECIPIENTS_MAX, recipientSchema } from '../domain/pack.ts';
import { defaultTicks, type SendPage, type SendResult, type SendView } from '../domain/send.ts';
import * as revoke from '../services/clientShare.ts';
import * as send from '../services/sendShortlist.ts';

/**
 * The send page's controller (AIV-P1-268): ticks start on everyone suggested "Interview", the job's hiring owner is the
 * first recipient, the first answer-by day is chosen and the reminder is on where email leaves. Every tick and field is a
 * draft; "Send" is the only thing that shares. A failed send keeps what was typed and says nothing was sent.
 */
export function useSendShortlistController(
  page: SendPage,
  services: Pick<typeof send, 'sendShortlist' | 'undoSend'> & Pick<typeof revoke, 'revokeClientLink'> = {
    ...send,
    ...revoke,
  },
  now: () => number = Date.now,
): SendView {
  const router = useRouter();
  const [showSent, setShowSent] = useState(page.sent !== null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(defaultTicks(page.rows)));
  const [everyone, setEveryone] = useState(false);
  const [nextKey, setNextKey] = useState(1);
  const [recipients, setRecipients] = useState<SendView['recipients']>(() => [
    page.recipient ? { key: 0, ...page.recipient, owner: true } : { key: 0, name: '', email: '', owner: false },
  ]);
  const [errors, setErrors] = useState<SendView['errors']>([]);
  const [answerBy, setAnswerBy] = useState(page.answerBy[0] ?? '');
  const [remind, setRemind] = useState(page.outbound);
  const [note, setNote] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SendView['error']>(null);
  const [linked, setLinked] = useState<SendView['linked']>(null);
  const undoUntil = page.sent?.undoUntil?.getTime() ?? 0;
  // Re-rendered when the window ends; a refused late undo closes it at once.
  const [, setWindowEnded] = useState(0);
  const [undoClosed, setUndoClosed] = useState(false);
  const undoOpen = !undoClosed && undoUntil > now();
  const [undoing, setUndoing] = useState(false);
  const [undo, setUndo] = useState<SendView['undo']>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeFailed, setRevokeFailed] = useState(false);

  // "Undo send" gives way to "Revoke link" when its window ends; the server refuses a late undo anyway.
  useEffect(() => {
    const left = undoUntil - now();
    if (left <= 0) return;
    const timer = setTimeout(() => setWindowEnded((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [undoUntil, now]);

  function validRecipients() {
    const seen = new Set<string>();
    const rowErrors = recipients.map(({ name, email }) => {
      const parsed = recipientSchema.safeParse({ name, email });
      const fields = new Set(parsed.success ? [] : parsed.error.issues.map((i) => i.path[0]));
      const key = email.trim().toLowerCase();
      const duplicate = !fields.has('email') && seen.has(key);
      seen.add(key);
      return {
        ...(fields.has('name') && { name: true as const }),
        ...(fields.has('email') ? { email: 'invalid' as const } : duplicate && { email: 'duplicate' as const }),
      };
    });
    setErrors(rowErrors);
    return rowErrors.every((e) => Object.keys(e).length === 0);
  }

  const noteTooLong = note.trim().length > NOTE_MAX;
  return {
    showSent,
    onAnother: () => {
      setShowSent(false);
      setUndo(null);
    },
    ticked,
    onTick: (id, on) =>
      setTicked((current) => {
        const next = new Set(current);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    everyone,
    onEveryone: () => setEveryone((on) => !on),
    recipients,
    onRecipientChange(index, field, value) {
      setRecipients((rows) =>
        rows.map((r, i) => (i === index ? { ...r, [field]: value, owner: field === 'email' ? false : r.owner } : r)),
      );
    },
    onAdd:
      recipients.length < RECIPIENTS_MAX
        ? () => {
            setRecipients((rows) => [...rows, { key: nextKey, name: '', email: '', owner: false }]);
            setNextKey(nextKey + 1);
          }
        : null,
    onRemove(index) {
      setRecipients((rows) => rows.filter((_, i) => i !== index));
      setErrors((rows) => rows.filter((_, i) => i !== index));
    },
    errors,
    answerBy,
    onAnswerBy: setAnswerBy,
    remind,
    onRemind: setRemind,
    note,
    onNote: setNote,
    noteTooLong,
    previewing,
    onPreview: setPreviewing,
    canSend: ticked.size > 0 && !pending,
    pending,
    error,
    onSend() {
      if (ticked.size === 0 || noteTooLong || !validRecipients()) return;
      setPending(true);
      setError(null);
      setLinked(null);
      const input = {
        jobId: page.jobId,
        // In rank order, as the page lists them.
        candidateIds: page.rows.filter((r) => ticked.has(r.candidateId)).map((r) => r.candidateId),
        recipients: recipients.map(({ name, email }) => ({ name, email })),
        answerBy,
        remind,
        note,
      };
      void services
        .sendShortlist(input)
        .then(
          (result: SendResult) => {
            if (result.status === 'error') return setError(result.error);
            if (result.status === 'linked') setLinked(result.links);
            setPreviewing(false);
            setShowSent(true);
            setUndo(null);
            setUndoClosed(false);
            router.refresh();
          },
          () => setError('failed'),
        )
        .finally(() => setPending(false));
    },
    linked,
    undoOpen,
    undoing,
    undo,
    onUndo() {
      const packId = page.sent?.packId;
      if (!packId) return;
      setUndoing(true);
      void services
        .undoSend({ jobId: page.jobId, packId })
        .then(
          (outcome) => {
            setUndo(outcome);
            if (outcome === 'expired') setUndoClosed(true);
            if (outcome === 'undone') {
              // Back to the draft as it was: the ticks, recipients and note are still here.
              setShowSent(false);
              setLinked(null);
            }
            router.refresh();
          },
          () => setUndo('failed'),
        )
        .finally(() => setUndoing(false));
    },
    revoking,
    revokeFailed,
    onRevoke(shareId) {
      const packId = page.sent?.packId;
      if (!packId) return;
      setRevoking(shareId);
      setRevokeFailed(false);
      void services
        .revokeClientLink({ jobId: page.jobId, packId, shareId })
        .then(
          (ok) => {
            setRevokeFailed(!ok);
            if (ok) router.refresh();
          },
          () => setRevokeFailed(true),
        )
        .finally(() => setRevoking(null));
    },
  };
}
