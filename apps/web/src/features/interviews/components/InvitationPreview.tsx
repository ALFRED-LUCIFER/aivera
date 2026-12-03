'use client';

// AIV-P2-090: the candidate's interview invitation as a preview, in the Schedule dialog once the time is saved. It shows
// the email the candidate will get (the Message artboard's Round 2 draft, with a "When" row in place of "Choose a
// time"), drafted from the same copy as the email itself (`emails.interviewInvitation`), in the shared preview card.
// Deviation: the greeting and the footer (privacy and delete-data links) are left out of the card; they are the same on
// every candidate email.
import { useTranslations } from '@credalent/i18n/react';
import { INTERVIEW_MINUTES } from '@credalent/notifications';
import { PreviewBanner } from '@credalent/ui';
import type { InvitationDraft } from '../domain/invitation.ts';
import type { ScheduleView } from '../domain/schedule.ts';

export function InvitationPreview({ view, draft }: { view: ScheduleView; draft: InvitationDraft }) {
  const t = useTranslations('interviews.invitation');
  const email = useTranslations('emails.interviewInvitation');
  const name = draft.candidate ?? t('unnamed');
  const rows: [string, string][] = [
    [email('round'), draft.roundName ?? email('roundNumber', { n: draft.round })],
    [email('with'), draft.interviewer],
    [email('when'), email('whenValue', { at: new Date(draft.scheduledAt) })],
    [email('length'), email('lengthValue', { minutes: INTERVIEW_MINUTES })],
  ];
  return (
    <PreviewBanner
      title={t('title', { name })}
      confirmLabel={t('send')}
      pendingLabel={t('sending')}
      cancelLabel={t('notNow')}
      footer={t('footer')}
      errorMessage={t('errors.failed')}
      consequence={t('consequence', { name })}
      onConfirm={view.onSendInvitation}
      onCancel={view.onNotNow}
    >
      <p className="text-meta font-semibold text-text-2">{t('notSent')}</p>
      <p className="mt-2">
        <span className="text-text-2">{t('subject')} </span>
        {email('subject', { jobTitle: draft.job })}
      </p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-text-2">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {draft.competencies.length > 0 && (
        <p className="mt-3">{email('expect', { list: draft.competencies.join(', ') })}</p>
      )}
      <p className="mt-3">{email.rich('reply', { hl: (chunks) => chunks })}</p>
      {view.invitationError && (
        <p role="alert" className="mt-3 text-meta font-semibold text-err-text">
          {t(`errors.${view.invitationError}`)}
        </p>
      )}
    </PreviewBanner>
  );
}
