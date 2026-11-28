'use client';

import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { Label, PreviewBanner, StatusBadge, Textarea } from '@credalent/ui';
import { useId } from 'react';
import { MESSAGE_MAX, type PreviewPerson, type RequestPreviewView } from '../domain/request.ts';

// AIV-P1-038: the evidence request preview, the shared inline PreviewBanner where the Candidate artboard
// (docs/01-design/artboards/Candidate.dc.html) draws it under the profile's header; with several people it is the
// Candidates and Evidence artboards' bulk preview. Deviations:
// - "Send request" is shown disabled: sending is AIV-P1-039, and the footer says nothing leaves Credalent;
// - no "See what Sara will see" link: the portal page it opens is AIV-P1-041, which does not exist yet;
// - the "Follow up automatically after 2 days, at most twice" checkbox is the Evidence artboard's line "Reminders after
//   2 days, at most twice. Replies go to you.": the draft holds that default policy, and choosing another belongs to
//   the send (AIV-P1-039);
// - "Sends by email from your address" reads "Sends by email, with replies to you": Credalent sends it, as the email
//   layout says ("Replies go to {name}");
// - the bulk preview shows each person's own message, so a recruiter reads what each will get before sending;
// - the template's label is "Message" with a note, never "drafted by Credalent", when the model did not draft it; a
//   person's saved edit is "Message" too;
// - the "Not sent yet" chip sits under the title, not on its row: inside the heading it would join the preview's name.

/** Stable, so it runs once per opening (the card is keyed on `opened`): focus moves into the preview. */
const focusOnOpen = (element: HTMLElement | null) => element?.focus();

export function EvidenceRequestPreview({ view }: { view: RequestPreviewView }) {
  const t = useTranslations('evidenceRequests');
  const format = useFormatter();
  const { status, people } = view;
  if (status === 'idle') return null;
  if (status !== 'ready')
    return (
      <output className="block text-body text-text-2">
        {t(status === 'drafting' ? 'drafting' : status === 'failed' ? 'openFailed' : status)}
      </output>
    );
  const one = people.length === 1 ? people[0] : undefined;
  const nameOf = (person: PreviewPerson) => person.name ?? t('unnamed');
  return (
    <PreviewBanner
      key={view.opened}
      level={2}
      title={one ? t('titleOne', { name: nameOf(one) }) : t('titleMany', { count: people.length })}
      consequence={
        one
          ? t('consequenceOne', { count: one.competencies })
          : t('consequenceMany', { names: format.list(people.map(nameOf), { type: 'conjunction' }) })
      }
      confirmLabel={t('send', { count: people.length })}
      pendingLabel={t('sending')}
      confirmDisabled
      cancelLabel={t('cancel')}
      footer={t('footer')}
      errorMessage={t('failed')}
      onConfirm={() => undefined}
      onCancel={view.onCancel}
    >
      <StatusBadge status="informational" label={t('notSent')} />
      <ul className="mt-3 flex flex-col gap-4">
        {people.map((person, i) => (
          <Message
            key={person.requestId}
            person={person}
            label={
              one ? t(person.source === 'model' ? 'drafted' : 'template') : t('messageTo', { name: nameOf(person) })
            }
            first={i === 0}
            view={view}
          />
        ))}
      </ul>
      <p className="mt-3 text-meta text-text-2">{t('followUp')}</p>
      {/* Mounted empty with the card: a status region that mounts with its text in it is often not announced. */}
      <output className="mt-2 block text-meta text-text-2">
        {view.saved !== null && t(view.saved ? 'saved' : 'saveFailed')}
      </output>
    </PreviewBanner>
  );
}

function Message({
  person,
  label,
  first,
  view,
}: {
  person: PreviewPerson;
  label: string;
  first: boolean;
  view: RequestPreviewView;
}) {
  const t = useTranslations('evidenceRequests');
  const id = useId();
  const noteId = useId();
  return (
    <li className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {person.source === 'template' && (
        <span id={noteId} className="text-meta text-text-2">
          {t('templateNote')}
        </span>
      )}
      <Textarea
        ref={first ? focusOnOpen : undefined}
        id={id}
        rows={6}
        maxLength={MESSAGE_MAX}
        className="resize-y"
        aria-describedby={person.source === 'template' ? noteId : undefined}
        value={person.message}
        onChange={(event) => view.onMessageChange(person.requestId, event.target.value)}
        onBlur={() => view.onMessageBlur(person.requestId)}
      />
    </li>
  );
}
