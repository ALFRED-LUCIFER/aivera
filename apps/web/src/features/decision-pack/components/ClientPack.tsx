'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Button, Label, SegmentedControl, Textarea } from '@credalent/ui';
import { useId } from 'react';
import { CLIENT_CHOICE_VALUES, type ClientChoicesView, type ClientView, type ShareDates } from '../domain/pack.ts';
import { PackPreview } from './PackPreview.tsx';

// AIV-P2-013, AIV-P2-014: the client's shortlist page at /share/[token], the same view "Preview the client view" shows
// the recruiter (PackPreview.tsx lists its deviations from ClientPack.dc.html), stored when the link was shared, with
// the client's Interview, Hold or Pass and feedback per candidate and "Send decisions to the recruiter". Deviations:
// - no recruiter frame, and the band shows the workspace's initials: its uploaded logo is served to signed-in members
//   only;
// - the card headings are the owner's redesign ("Proven by their work", "Still their word: test in the interview"),
//   not the artboard's "Backed by evidence" and "Still to test in the interview" (AIV-P1-176);
// - once sent, the choices stay on the page read-only with "Sent on <date>", one submission per link;
// - on a decided pack (AIV-P1-218) there is no reply: the recipient reviews the recorded decisions, so neither the
//   choices nor "Send decisions to the recruiter" are drawn.

export function ClientPack({
  view,
  share,
  choices,
  decided,
}: {
  view: ClientView;
  share: ShareDates;
  choices: ClientChoicesView;
  /** The pack's decisions are recorded now: review only (AIV-P1-218). */
  decided: boolean;
}) {
  const t = useTranslations('clientPack');
  const names = new Map(view.members.map((m) => [m.candidateId, m.name ?? t('unnamed')] as const));
  return (
    <main className="mx-auto flex w-full max-w-260 flex-col gap-6 p-4 sm:p-8">
      <PackPreview
        preview={view}
        branding={{ name: view.workspace, logoSrc: null, accent: view.accent }}
        share={share}
        renderChoice={(candidateId, name) =>
          decided ? null : <ClientChoice candidateId={candidateId} name={name} choices={choices} />
        }
      />
      {decided ? (
        <p className="text-meta text-text-2">{t('notContacted')}</p>
      ) : (
        <section aria-label={t('send')} className="flex flex-col items-start gap-2">
          {choices.sentAt ? (
            <output className="block text-body text-text">
              {choices.justSent ? t('sent') : t('sentOn', { date: choices.sentAt })}
            </output>
          ) : (
            <>
              <Button variant="primary" disabled={choices.pending} onClick={choices.onSend}>
                {choices.pending ? t('sending') : t('send')}
              </Button>
              {choices.missing.length > 0 && (
                <p role="alert" className="text-meta text-err-text">
                  {choices.missing.map((id) => t('choose', { name: names.get(id) ?? t('unnamed') })).join(' ')}
                </p>
              )}
              {choices.error && (
                <p role="alert" className="text-meta text-err-text">
                  {t(`error.${choices.error}`)}
                </p>
              )}
            </>
          )}
          <p className="text-meta text-text-2">{t('notContacted')}</p>
        </section>
      )}
    </main>
  );
}

/** Interview, Hold or Pass for one candidate, a labelled radio group, with optional feedback; read-only once sent. */
function ClientChoice({
  candidateId,
  name,
  choices,
}: {
  candidateId: string;
  name: string;
  choices: ClientChoicesView;
}) {
  const t = useTranslations('clientPack');
  const id = useId();
  const missing = choices.missing.includes(candidateId);
  const readOnly = choices.sentAt !== null || choices.pending;
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-4">
      <SegmentedControl
        legend={t('legend', { name })}
        options={CLIENT_CHOICE_VALUES.map((value) => ({ value, label: t(`choices.${value}`) }))}
        // '' checks no option: the group stays controlled before anything is chosen.
        value={choices.choices[candidateId] ?? ''}
        disabled={readOnly}
        onValueChange={(value) => choices.onChoose(candidateId, value as (typeof CLIENT_CHOICE_VALUES)[number])}
        aria-invalid={missing}
        {...(missing && { 'aria-describedby': `${id}-missing` })}
      />
      {missing && (
        <p id={`${id}-missing`} className="text-meta text-err-text">
          {t('choose', { name })}
        </p>
      )}
      <Label htmlFor={`${id}-feedback`}>{t('feedback')}</Label>
      <Textarea
        id={`${id}-feedback`}
        rows={2}
        maxLength={1000}
        readOnly={readOnly}
        value={choices.feedback[candidateId] ?? ''}
        onChange={(event) => choices.onFeedback(candidateId, event.target.value)}
      />
    </div>
  );
}

/** An expired, revoked or unknown link: only which, with no candidate data. */
export function ClientLinkGone({ status }: { status: 'expired' | 'revoked' | 'unknown' | 'limited' }) {
  const t = useTranslations('clientPack');
  return (
    <main className="mx-auto flex w-full max-w-180 flex-col gap-3 p-8">
      <h1 className="font-display text-title text-text">{t('pageTitle')}</h1>
      <p className="text-body text-text-2">{t(status)}</p>
    </main>
  );
}
