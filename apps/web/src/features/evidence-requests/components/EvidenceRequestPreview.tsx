'use client';

import { useFormatter, useTranslations } from '@credalent/i18n/react';
import { buttonClassName, Checkbox, Label, PreviewBanner, StatusBadge, SuccessBanner, Textarea } from '@credalent/ui';
import Link from 'next/link';
import { useId } from 'react';
import {
  firstNameOf,
  MESSAGE_MAX,
  previewPath,
  sendsTemplateUnedited,
  type PreviewPerson,
  type RequestPreviewView,
} from '../domain/request.ts';

// AIV-P1-038: the evidence request preview, the shared inline PreviewBanner where the Candidate artboard
// (docs/01-design/artboards/Candidate.dc.html) draws it under the profile's header; with several people it is the
// Candidates and Evidence artboards' bulk preview. Deviations:
// - "Send request" is disabled where sending is off (OUTBOUND, AIV-P1-165), and the footer says nothing leaves
//   Credalent; it is disabled too while a message is still the unedited template, which quotes claims as recorded;
// - the sent banner says "Their assessment updates when they reply", not "Her": Credalent does not know a pronoun;
// - the bulk banner leaves out "Credalent follows up after 2 days…": the follow-ups run from AIV-P1-040;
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
  const { status, people } = view;
  const one = people.length === 1 ? people[0] : undefined;
  return (
    <>
      {/* Mounted empty from the start: a status region that mounts with its text in it is often not announced. */}
      <SuccessBanner>
        {status === 'sent' &&
          (one ? t('sentOne', { name: one.name ?? t('unnamed') }) : t('sentMany', { count: people.length }))}
      </SuccessBanner>
      {status === 'ready' ? (
        <Card view={view} />
      ) : (
        status !== 'idle' &&
        status !== 'sent' && (
          <output className="block text-body text-text-2">
            {t(status === 'drafting' ? 'drafting' : status === 'failed' ? 'openFailed' : status)}
          </output>
        )
      )}
    </>
  );
}

function Card({ view }: { view: RequestPreviewView }) {
  const t = useTranslations('evidenceRequests');
  const format = useFormatter();
  const { people } = view;
  const one = people.length === 1 ? people[0] : undefined;
  const nameOf = (person: PreviewPerson) => person.name ?? t('unnamed');
  const unedited = people.some((person) => sendsTemplateUnedited(person.message, person.templateAsk));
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
      confirmDisabled={!view.canSend || unedited}
      secondaryAction={
        one && (
          <Link href={previewPath(view.jobId, one.requestId)} className={buttonClassName()}>
            {t('seeWhat', { named: firstNameOf(one.name) ? 'yes' : 'no', firstName: firstNameOf(one.name) ?? '' })}
          </Link>
        )
      }
      cancelLabel={t('cancel')}
      footer={t(view.canSend ? 'footer' : 'footerOff')}
      errorMessage={t(
        view.sendError === null || view.sendError === 'failed' ? 'failed' : `sendRefused.${view.sendError}`,
      )}
      onConfirm={view.onSend}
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
      <Checkbox
        className="mt-3"
        label={t('followUp')}
        checked={view.followUp}
        onChange={(event) => view.onFollowUpChange(event.target.checked)}
      />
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
  // The note stays while the template's quoted claims stand, a saved greeting-only edit included.
  const noted = person.source === 'template' || sendsTemplateUnedited(person.message, person.templateAsk);
  return (
    <li className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {noted && (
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
        aria-describedby={noted ? noteId : undefined}
        value={person.message}
        onChange={(event) => view.onMessageChange(person.requestId, event.target.value)}
        onBlur={() => view.onMessageBlur(person.requestId)}
      />
    </li>
  );
}
