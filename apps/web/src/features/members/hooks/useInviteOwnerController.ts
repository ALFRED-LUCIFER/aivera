import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { inviteOwnerSchema, type InviteLink, type InviteOwnerView } from '../domain/members.ts';
import { copyInviteLinkAgain, inviteToJob } from '../services/memberActions.ts';
import { useCopyLink } from './useCopyLink.ts';

const actions = { inviteToJob, copyInviteLinkAgain };

/**
 * "Invite a hiring owner" for one job (AIV-P1-280), from Add a job and the job header: the name, email and reason
 * (pre-filled, editable), Confirm, the only thing that writes, then the address emailed or the link to copy, shown once.
 * "Copy the link again" makes a new link for the job's open invitation. A failed confirm keeps what was typed.
 */
export function useInviteOwnerController(
  jobId: string,
  defaultReason: string,
  role: 'hiring_owner' | 'interviewer' = 'hiring_owner',
  services = actions,
): InviteOwnerView {
  const router = useRouter();
  const copyLink = useCopyLink();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState(defaultReason);
  const [link, setLink] = useState<InviteLink | null>(null);
  const [emailed, setEmailed] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const input = { jobId, role, name, email: email.trim(), reason };

  return {
    open,
    onOpenChange: (next: boolean) => {
      setOpen(next);
      if (!next) return;
      setLink(null);
      setEmailed(null);
    },
    name,
    onNameChange: setName,
    email,
    onEmailChange: setEmail,
    reason,
    onReasonChange: setReason,
    canConfirm: inviteOwnerSchema.safeParse(input).success,
    link: link && copyLink(link),
    emailed,
    copyFailed,
    async onConfirm() {
      const result = await services.inviteToJob(input);
      // Rejecting shows the card's "nothing was changed" message and keeps the dialog open.
      if (!result.ok) throw new Error('invite failed');
      setOpen(false);
      setName('');
      setEmail('');
      setReason(defaultReason);
      if (result.link) setLink(result.link);
      else setEmailed(input.email);
      router.refresh();
    },
    async onCopyAgain(invitationId: string) {
      const result = await services.copyInviteLinkAgain({ jobId, invitationId });
      setCopyFailed(!result.ok);
      if (!result.ok) return;
      setEmailed(null);
      setLink(result.link);
    },
  };
}
