'use client';

import { useFormatter, useTranslations } from '@credalent/i18n/react';
import {
  Button,
  buttonClassName,
  Checkbox,
  Input,
  Label,
  PreviewBanner,
  StatusBadge,
  SuccessBanner,
  Textarea,
} from '@credalent/ui';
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
// - where sending is off (OUTBOUND, AIV-P1-165) the confirm reads "Create request and copy link" and the follow-up
//   checkbox is left out: Credalent sends nothing, so it chases nothing (AIV-P1-204); the link panel and "Make a new
//   link" are not on the artboard, which draws only the emailed request; the confirm is disabled while a message is
//   still the unedited template, which quotes claims as recorded;
// - the sent banner says "Their assessment updates when they reply", not "Her": Credalent does not know a pronoun;
// - the reminder line and the follow-up checkbox state the workspace's settings (AIV-P1-107), not a fixed "2 days, at
//   most twice"; with follow-up unticked the bulk line reads "No automatic reminders.";
// - the bulk preview and its sent banner use the Evidence artboard's copy ("evidence requests to 3 people", "each get a
//   message naming only their own gaps… Reminders after…", "My desk will tell you if anyone goes quiet") on the
//   ranking too, which draws "evidence request to 3 people" and "Credalent follows up after 2 days and flags…": one
//   shared preview, one copy;
// - the names are joined as the locale lists them ("Priya Nair, Omar Al Suwaidi, and Maria Santos"), with the serial
//   comma the artboard leaves out;
// - shortcut: "My desk will tell you if anyone goes quiet" is the artboard's promise, but My desk does not list quiet
//   requests until AIV-P2-017 consumes EvidenceRequestQuiet.v1; meanwhile the Evidence page's request line reads
//   "no reply". Keep the copy only if the owner accepts it before AIV-P2-017 ships;
// - the bulk preview leaves out "See what they will see": it shows each person's own message inline, and the upload
//   page preview is one request's;
// - "Sends by email from your address" reads "Sends by email, with replies to you": Credalent sends it, as the email
//   layout says ("Replies go to {name}");
// - the bulk preview shows each person's own message, so a recruiter reads what each will get before sending;
// - the template's label is "Message" with a note, never "drafted by Credalent", when the model did not draft it; a
//   person's saved edit is "Message" too;
// - the "Not sent yet" chip sits under the title, not on its row: inside the heading it would join the preview's name;
// - one person's preview lists what the request asks for (AIV-P1-210), which the artboard does not draw: its claims as
//   recorded and, last, "A public repository of your own work" for a listed GitHub profile Credalent could not read,
//   with a checkbox to leave it out unless it is the only item; the bulk preview sends every item. Left out, it is
//   removed at the send, so "See what Maria will see" still shows its slot until then;
// - and, last, "Confirm the GitHub login on your CV" (AIV-P1-187) when the authorship cap holds a CV-profile
//   repository down: it cannot be left out, and the message gains one line asking for it.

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
      ) : status === 'linked' ? (
        <LinkPanel view={view} />
      ) : status === 'linkSent' ? (
        // shortcut: a link request's status shows only when "Request evidence" is opened again: the profile has no
        // request-status line for any request yet; add one with the profile's request history (AIV-P1-021).
        <div className="flex flex-col items-start gap-2">
          <StatusBadge status="informational" label={t('link.status')} />
          <p className="text-body text-text-2">{t('link.followUpYourself')}</p>
          <Button onClick={view.onReissuePreview}>{t('link.newLink')}</Button>
        </div>
      ) : status === 'reissue' ? (
        <PreviewBanner
          level={2}
          title={t('link.reissueTitle', { name: one?.name ?? t('unnamed') })}
          consequence={t('link.reissueConsequence')}
          confirmLabel={t('link.newLink')}
          pendingLabel={t('link.reissuing')}
          cancelLabel={t('cancel')}
          footer={t('footerLink')}
          errorMessage={t('link.reissueFailed')}
          onConfirm={view.onReissue}
          onCancel={view.onCancel}
        />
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
  const reminders = { days: view.policy.afterDays, max: view.policy.maxCount };
  return (
    <PreviewBanner
      key={view.opened}
      level={2}
      title={one ? t('titleOne', { name: nameOf(one) }) : t('titleMany', { count: people.length })}
      consequence={
        one
          ? t(view.canSend ? 'consequenceOne' : 'consequenceLink', { count: one.competencies })
          : t('consequenceMany', {
              names: format.list(people.map(nameOf), { type: 'conjunction' }),
              ...reminders,
              // Off (the pilot), nothing is emailed, so nothing is chased.
              followUp: view.canSend && view.followUp && view.policy.maxCount > 0 ? 'on' : 'off',
            })
      }
      // Off, only one request is created by link; the bulk preview keeps "Send N requests", disabled (AIV-P1-107).
      confirmLabel={view.canSend || !one ? t('send', { count: people.length }) : t('sendLink')}
      pendingLabel={t(view.canSend || !one ? 'sending' : 'sendingLink')}
      confirmDisabled={(!view.canSend && !one) || unedited}
      secondaryAction={
        one && (
          <Link href={previewPath(view.jobId, one.requestId)} className={buttonClassName()}>
            {t('seeWhat', { named: firstNameOf(one.name) ? 'yes' : 'no', firstName: firstNameOf(one.name) ?? '' })}
          </Link>
        )
      }
      cancelLabel={t('cancel')}
      footer={t(view.canSend ? 'footer' : one ? 'footerLink' : 'footerOff')}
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
      {one && <Items person={one} view={view} />}
      {view.skipped.length > 0 && (
        <p className="mt-3 text-meta text-text-2">
          {t('skipped', {
            people: format.list(
              view.skipped.map(({ name, outcome }) => t('skippedPerson', { name: name ?? t('unnamed'), outcome })),
              { type: 'conjunction' },
            ),
          })}
        </p>
      )}
      {/* A workspace that never follows up has nothing to turn off. */}
      {view.canSend && view.policy.maxCount > 0 && (
        <Checkbox
          className="mt-3"
          label={t('followUp', reminders)}
          checked={view.followUp}
          onChange={(event) => view.onFollowUpChange(event.target.checked)}
        />
      )}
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

/** What one request asks for: its claims as recorded, then the listed-profile item (AIV-P1-210). */
function Items({ person, view }: { person: PreviewPerson; view: RequestPreviewView }) {
  const t = useTranslations('evidenceRequests');
  const id = useId();
  const { claims, listedProfile, confirmLogin } = person;
  return (
    <section aria-labelledby={id} className="mt-3 flex flex-col gap-1.5">
      <h3 id={id} className="text-meta font-semibold text-text">
        {t('items.title')}
      </h3>
      <ol className="flex list-decimal flex-col gap-1 ps-5 text-body">
        {claims.map((text, i) => (
          <li key={i}>{t('message.quoted', { text })}</li>
        ))}
        {listedProfile !== null && (
          <li>
            {/* The only item cannot be left out: there would be nothing to send. */}
            {claims.length === 0 ? (
              t('items.listedProfile')
            ) : (
              <Checkbox
                label={t('items.listedProfile')}
                checked={listedProfile}
                onChange={(event) => view.onListedProfileChange(person.requestId, event.target.checked)}
              />
            )}
          </li>
        )}
        {confirmLogin && <li>{t('items.confirmLogin')}</li>}
      </ol>
      {listedProfile !== null && claims.length > 0 && <p className="text-meta text-text-2">{t('items.leaveOut')}</p>}
    </section>
  );
}

/** The link and the message to copy, shown once (AIV-P1-204): the person sends them; Credalent emailed nothing. */
function LinkPanel({ view }: { view: RequestPreviewView }) {
  const t = useTranslations('evidenceRequests');
  const linkId = useId();
  const messageId = useId();
  const name = view.people[0]?.name ?? t('unnamed');
  if (!view.link) return null;
  return (
    <section aria-labelledby={`${linkId}-title`} className="flex flex-col gap-3 rounded-md border border-border p-4">
      <h2 id={`${linkId}-title`} className="text-h3">
        {t('link.title', { name })}
      </h2>
      <StatusBadge status="informational" label={t('link.status')} />
      {view.link.reason && <p className="text-body font-semibold">{t(`link.why.${view.link.reason}`)}</p>}
      <p className="text-body">{t('link.once', { name })}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={linkId}>{t('link.linkLabel')}</Label>
        <div className="flex gap-2">
          <Input ref={focusOnOpen} id={linkId} readOnly value={view.link.url} className="flex-1" />
          <Button aria-label={t('link.copyLink')} onClick={() => view.onCopy('link')}>
            {t('link.copy')}
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={messageId}>{t('link.messageLabel')}</Label>
        <Textarea id={messageId} readOnly rows={6} value={view.link.message} />
        <Button className="self-start" aria-label={t('link.copyMessage')} onClick={() => view.onCopy('message')}>
          {t('link.copy')}
        </Button>
      </div>
      <p className="text-meta text-text-2">{t('link.followUpYourself')}</p>
      {/* Mounted empty with the panel: a status region that mounts with its text in it is often not announced. */}
      <output className="block text-meta text-text-2">{view.copied && t(`link.copied.${view.copied}`)}</output>
      <Button className="self-start" onClick={view.onCancel}>
        {t('link.close')}
      </Button>
    </section>
  );
}
