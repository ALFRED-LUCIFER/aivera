'use client';

import { InviteForm } from '@/features/members/components/InviteForm.tsx';
import { MembersTable } from '@/features/members/components/MembersTable.tsx';
import type { MemberRow, Option } from '@/features/members/domain/members.ts';
import { useCopyLink } from '@/features/members/hooks/useCopyLink.ts';
import { useInviteController } from '@/features/members/hooks/useInviteController.ts';
import { useMembersController } from '@/features/members/hooks/useMembersController.ts';

type Props = { rows: MemberRow[]; jobs: Option[]; clients: Option[] | null; outbound: boolean };

export function Members({ rows, jobs, clients, outbound }: Props) {
  const invite = useInviteController();
  const manage = useMembersController();
  const panel = useCopyLink();
  const invited = invite.state.invited;
  return (
    <div className="flex flex-col gap-10">
      <MembersTable
        rows={rows}
        jobs={jobs}
        clients={clients}
        {...manage}
        link={manage.state.link && panel(manage.state.link)}
      />
      {/* Outbound email off (OUTBOUND, AIV-P1-165): the form makes a link the admin sends themselves (AIV-P1-205). */}
      <InviteForm
        jobs={jobs}
        clients={clients}
        {...invite}
        outbound={outbound}
        link={invited?.path ? panel({ email: invited.email, expiresAt: invited.expiresAt, path: invited.path }) : null}
      />
    </div>
  );
}
