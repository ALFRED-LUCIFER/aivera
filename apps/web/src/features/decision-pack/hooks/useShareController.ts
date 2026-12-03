import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { shareInputSchema, type ShareView } from '../domain/pack.ts';
import * as actions from '../services/clientShare.ts';

/**
 * "Share with client" and "Revoke link" on the pack (AIV-P2-013): the client's name and email, then Confirm in the
 * preview, the only thing that sends. A confirm with a field missing says which and sends nothing; a failure keeps what
 * was typed. With sending off here the link comes back once, to copy.
 */
export function useShareController(pack: { jobId: string; packId: string }, services = actions): ShareView {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [errors, setErrors] = useState<ShareView['errors']>({});
  const [rawData, setRawData] = useState(false);
  const [linked, setLinked] = useState<ShareView['linked']>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeFailed, setRevokeFailed] = useState(false);

  return {
    open,
    onOpenChange(next) {
      setOpen(next);
      setErrors({});
      setRawData(false);
    },
    clientName,
    onClientNameChange: setClientName,
    clientEmail,
    onClientEmailChange: setClientEmail,
    errors,
    rawData,
    async onConfirm() {
      const input = { jobId: pack.jobId, packId: pack.packId, clientName, clientEmail };
      const parsed = shareInputSchema.safeParse(input);
      if (!parsed.success) {
        const fields = new Set(parsed.error.issues.map((i) => i.path[0]));
        setErrors({
          ...(fields.has('clientName') && { clientName: true }),
          ...(fields.has('clientEmail') && { clientEmail: true }),
        });
        return false;
      }
      setErrors({});
      const result = await services.shareWithClient(input);
      if (result.status === 'error') {
        setRawData(result.error === 'rawData');
        // Rejecting shows the card's "nothing was sent" message and keeps the dialog open.
        throw new Error(result.error);
      }
      if (result.status === 'linked') setLinked({ url: result.url, client: parsed.data.clientName });
      setOpen(false);
      setClientName('');
      setClientEmail('');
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
