import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RECIPIENTS_MAX, recipientSchema, type ClientLinks, type ShareView } from '../domain/pack.ts';
import * as actions from '../services/clientShare.ts';

type Row = ShareView['recipients'][number];

/**
 * "Share pack" and "Revoke link" on the pack (AIV-P2-013, AIV-P1-218): 1 to 10 people, each a name and an email, the
 * job's hiring owner offered first, then Confirm in the preview, the only thing that sends. A confirm with a row wrong
 * says which and sends nothing to anyone; a failure keeps what was typed. With sending off here each link comes back
 * once, to copy.
 */
export function useShareController(
  pack: { jobId: string; packId: string },
  hiringOwner: ClientLinks['hiringOwner'] = null,
  services = actions,
): ShareView {
  const router = useRouter();
  // A row's key stays with it when another row is removed, so focus and errors stay on the right person.
  const [nextKey, setNextKey] = useState(1);
  const initial = (): Row[] => [
    hiringOwner ? { key: 0, ...hiringOwner, owner: true } : { key: 0, name: '', email: '', owner: false },
  ];
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState<Row[]>(initial);
  const [errors, setErrors] = useState<ShareView['errors']>([]);
  const [rawData, setRawData] = useState(false);
  const [linked, setLinked] = useState<ShareView['linked']>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeFailed, setRevokeFailed] = useState(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      setErrors([]);
      setRawData(false);
    },
    recipients,
    onRecipientChange(index, field, value) {
      // An edited email is no longer the hiring owner's row.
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
    rawData,
    async onConfirm() {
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
      if (recipients.length === 0 || rowErrors.some((e) => Object.keys(e).length > 0)) {
        setErrors(rowErrors);
        return false;
      }
      setErrors([]);
      const input = {
        jobId: pack.jobId,
        packId: pack.packId,
        recipients: recipients.map(({ name, email }) => ({ name, email })),
      };
      const result = await services.shareWithClient(input);
      if (result.status === 'error') {
        setRawData(result.error === 'rawData');
        // Rejecting shows the card's "nothing was sent" message and keeps the dialog open.
        throw new Error(result.error);
      }
      if (result.status === 'linked') setLinked(result.links);
      setOpen(false);
      setRecipients(initial());
      router.refresh();
      return true;
    },
    linked,
    onDismissLinked: () => setLinked(null),
    revoking,
    revokeFailed,
    onRevoke(shareId) {
      setRevoking(shareId);
      setRevokeFailed(false);
      void services
        .revokeClientLink({ jobId: pack.jobId, packId: pack.packId, shareId })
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
