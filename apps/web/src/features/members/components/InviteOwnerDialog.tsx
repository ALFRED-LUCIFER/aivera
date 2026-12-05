'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Input, Label, PreviewConfirmCard, SuccessBanner, Textarea } from '@credalent/ui';
import type { ReactNode } from 'react';
import { useId } from 'react';
import { OWNER_REASON_MAX, type InviteOwnerView } from '../domain/members.ts';
import { InviteLinkPanel } from './InviteLinkPanel.tsx';

/**
 * "Invite a hiring owner" for one job (AIV-P1-280), from Add a job and the job header: the Members invitation (AIV-P1-003)
 * with role hiring owner and this job only, in the shared preview-confirm card. With email off the single-use link is
 * shown once (AIV-P1-205); `copyAgainId`, the job's open invitation, offers "Copy the link again", a new link.
 * Deviations: no artboard draws this dialog, so it takes the Members invitation's fields with the job fixed; the reason
 * is pre-filled and editable, as the audit log records it.
 */
export function InviteOwnerDialog({
  view,
  trigger,
  jobTitle,
  outbound,
  copyAgainId = null,
  guest = false,
}: {
  view: InviteOwnerView;
  trigger: ReactNode;
  jobTitle: string;
  /** Credalent sends email here (OUTBOUND); off, the invitee gets a link the inviter sends (AIV-P1-205). */
  outbound: boolean;
  copyAgainId?: string | null;
  /** A guest interviewer for the job (AIV-P1-281), not its hiring owner: the title and preview say so. */
  guest?: boolean;
}) {
  const t = useTranslations('members.owner');
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <PreviewConfirmCard
          title={t(guest ? 'guestTitle' : 'title')}
          trigger={trigger}
          open={view.open}
          onOpenChange={view.onOpenChange}
          closeLabel={t('close')}
          confirmLabel={t('confirm')}
          pendingLabel={t('pending')}
          cancelLabel={t('cancel')}
          footer={t('footer')}
          errorMessage={t('failed')}
          confirmDisabled={!view.canConfirm}
          onConfirm={view.onConfirm}
          onCancel={() => {}}
          consequence={t(outbound ? 'emailed' : 'linked')}
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>{t('name')}</Label>
              <Input
                id={`${id}-name`}
                required
                maxLength={120}
                autoComplete="off"
                value={view.name}
                onChange={(event) => view.onNameChange(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-email`}>{t('email')}</Label>
              <Input
                id={`${id}-email`}
                type="email"
                required
                maxLength={254}
                autoComplete="off"
                value={view.email}
                onChange={(event) => view.onEmailChange(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-reason`}>{t('reason')}</Label>
              <Textarea
                id={`${id}-reason`}
                required
                rows={2}
                maxLength={OWNER_REASON_MAX}
                value={view.reason}
                onChange={(event) => view.onReasonChange(event.target.value)}
              />
            </div>
            {view.name.trim() && (
              <p>{t(guest ? 'guestPreview' : 'preview', { name: view.name.trim(), job: jobTitle })}</p>
            )}
          </div>
        </PreviewConfirmCard>
        {copyAgainId && (
          <Button variant="secondary" onClick={() => void view.onCopyAgain(copyAgainId)}>
            {t('copyAgain')}
          </Button>
        )}
      </div>
      {view.copyFailed && (
        <p role="alert" className="text-body text-err-text">
          {t('copyAgainFailed')}
        </p>
      )}
      <SuccessBanner>{view.emailed && t('sent', { email: view.emailed })}</SuccessBanner>
      {view.link && <InviteLinkPanel {...view.link} />}
    </div>
  );
}
