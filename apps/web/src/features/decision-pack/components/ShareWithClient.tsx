'use client';

import { useTimeZone, useTranslations } from '@credalent/i18n/react';
import { Button, Card, Chip, Input, Label, PreviewConfirmCard } from '@credalent/ui';
import { useId } from 'react';
import { RECIPIENTS_MAX, type ClientLinks, type ShareView } from '../domain/pack.ts';

// AIV-P2-013: "Share with client" beside "Preview the client view", and the pack's client links with "Revoke link".
// Deviations: the Pack artboard (docs/01-design/artboards/Pack.dc.html) draws neither; they use the shared
// preview-confirm card ("Nothing changes until you confirm.") and the email's own copy (EPack.dc.html) as its preview.
// The link's length is the workspace setting (AIV-P1-051), shown, not chosen here: an owner decision (18 Nov 2026).
// AIV-P1-218: 1 to 10 people, one fieldset each with "Add another person", the job's hiring owner offered first; one
// link per person, all or nothing.

type PackFacts = { job: string; count: number; competencies: number };

const error = (id: string, message: string) => (
  <span id={id} role="alert" className="text-meta text-err-text">
    {message}
  </span>
);

/** The trigger and the preview-confirm card: who gets a link, the links' expiry and the email preview. */
export function ShareWithClient({ view, links, pack }: { view: ShareView; links: ClientLinks; pack: PackFacts }) {
  const t = useTranslations('decisionPack.share');
  const tEmail = useTranslations('emails.packShared');
  const formId = useId();
  const count = view.recipients.length;
  const { expiresAt } = links;
  return (
    <PreviewConfirmCard
      title={t('title')}
      trigger={<Button>{t('open')}</Button>}
      open={view.open}
      onOpenChange={view.onOpenChange}
      closeLabel={t('close')}
      consequence={links.outbound ? t('consequence', { count }) : t('consequenceLink', { count })}
      confirmLabel={links.outbound ? t('send') : t('createLink')}
      pendingLabel={t('sending')}
      cancelLabel={t('cancel')}
      footer={t('footer')}
      errorMessage={view.rawData ? t('rawData') : t('failed')}
      onConfirm={view.onConfirm}
      onCancel={() => {}}
    >
      <div className="flex flex-col gap-4">
        {view.recipients.map((row, i) => {
          const id = `${formId}-${i}`;
          const errors = view.errors[i] ?? {};
          const legend = row.owner
            ? row.name.trim()
              ? t('ownerRow', { name: row.name })
              : t('ownerRowUnnamed')
            : t('person', { n: i + 1 });
          return (
            <fieldset key={row.key} className="flex flex-col gap-3 rounded-card border border-border p-3">
              <legend className="px-1 text-meta font-semibold text-text">{legend}</legend>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>{t('clientName')}</Label>
                <Input
                  id={`${id}-name`}
                  required
                  maxLength={120}
                  autoComplete="off"
                  aria-invalid={errors.name || undefined}
                  aria-describedby={`${id}-hint${errors.name ? ` ${id}-name-error` : ''}`}
                  value={row.name}
                  onChange={(event) => view.onRecipientChange(i, 'name', event.target.value)}
                />
                <span id={`${id}-hint`} className="text-meta text-text-2">
                  {t('clientNameHint')}
                </span>
                {errors.name && error(`${id}-name-error`, t('nameRequired'))}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-email`}>{t('clientEmail')}</Label>
                <Input
                  id={`${id}-email`}
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="off"
                  aria-invalid={errors.email ? true : undefined}
                  aria-describedby={errors.email ? `${id}-email-error` : undefined}
                  value={row.email}
                  onChange={(event) => view.onRecipientChange(i, 'email', event.target.value)}
                />
                {errors.email &&
                  error(`${id}-email-error`, errors.email === 'duplicate' ? t('emailDuplicate') : t('emailInvalid'))}
              </div>
              {count > 1 && (
                <Button
                  className="self-start"
                  aria-label={t('removeFor', { who: legend })}
                  onClick={() => view.onRemove(i)}
                >
                  {t('remove')}
                </Button>
              )}
            </fieldset>
          );
        })}
        {view.onAdd ? (
          <Button className="self-start" onClick={view.onAdd}>
            {t('add')}
          </Button>
        ) : (
          <p className="text-meta text-text-2">{t('max', { max: RECIPIENTS_MAX })}</p>
        )}
        <p className="text-meta text-text-2">{t('expiry', { days: links.days, date: expiresAt })}</p>
        {links.outbound && (
          <section aria-label={t('emailPreview')} className="flex flex-col gap-2 rounded-card bg-surface-subtle p-4">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-meta font-semibold text-text-2">{t('emailPreview')}</span>
              <Chip>{t('notSent')}</Chip>
            </span>
            <p className="text-body text-text">
              <span className="text-text-2">{t('subject')}</span> {tEmail('subject', { jobTitle: pack.job })}
            </p>
            <p className="text-body font-semibold text-text">{tEmail('heading')}</p>
            <p className="text-body text-text">
              {tEmail('intro', {
                sender: links.sender,
                workspace: links.workspace,
                count: pack.count,
                jobTitle: pack.job,
              })}
            </p>
            <p className="text-body text-text">{tEmail('body', { competencies: pack.competencies })}</p>
            <p className="text-body text-text">{tEmail.markup('expires', { expiresAt, hl: (chunks) => chunks })}</p>
          </section>
        )}
      </div>
    </PreviewConfirmCard>
  );
}

/** The pack's client links, newest first: who, when, until when, last opened, and "Revoke link" while active. */
export function ClientLinksList({ view, links }: { view: ShareView; links: ClientLinks }) {
  const t = useTranslations('decisionPack.share');
  const linkId = useId();
  return (
    <section aria-labelledby="client-links" className="flex flex-col gap-3">
      <h3 id="client-links" className="text-section text-text">
        {t('links')}
      </h3>
      {view.linked && (
        <Card>
          <div className="flex flex-col gap-3">
            <output className="block text-body text-text">{t('linked', { count: view.linked.length })}</output>
            {view.linked.map((link, i) => (
              <div key={link.url} className="flex flex-col gap-1.5">
                <Label htmlFor={`${linkId}-${i}`}>{t('copyFor', { client: link.client })}</Label>
                <Input id={`${linkId}-${i}`} readOnly value={link.url} onFocus={(event) => event.target.select()} />
              </div>
            ))}
            <Button className="self-start" onClick={view.onDismissLinked}>
              {t('close')}
            </Button>
          </div>
        </Card>
      )}
      {links.links.length === 0 ? (
        <p className="text-body text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {links.links.map((link) => (
            <li
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border p-3"
            >
              <div className="flex flex-col gap-0.5">
                <span className="text-body text-text">
                  {t('sharedWith', { client: link.clientName, date: link.sharedAt })}
                </span>
                <span className="text-meta text-text-2">
                  {[
                    t('until', { date: link.expiresAt }),
                    link.respondedAt
                      ? t('responded', { date: link.respondedAt })
                      : link.lastOpenedAt
                        ? t('opened', { date: link.lastOpenedAt })
                        : t('notOpened'),
                  ].join(' · ')}
                </span>
              </div>
              <span className="flex items-center gap-3">
                {/* The word carries the state; the chip is neutral ink, so colour adds nothing alone. */}
                <Chip>{t(`state.${link.state}`)}</Chip>
                {link.state === 'active' && (
                  <Button
                    aria-label={t('revokeFor', { client: link.clientName })}
                    disabled={view.revoking === link.id}
                    onClick={() => view.onRevoke(link.id)}
                  >
                    {t('revoke')}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {view.revokeFailed && (
        <p role="alert" className="text-meta text-err-text">
          {t('revokeFailed')}
        </p>
      )}
    </section>
  );
}

/**
 * "Client said: Interview" with the client's feedback (AIV-P2-015), from the newest link the client answered. It informs:
 * the recorded decision is what moves a stage (AGENTS.md 1.5).
 */
export function ClientSaid({ links, candidateId }: { links: ClientLinks; candidateId: string }) {
  const t = useTranslations('decisionPack.share');
  const timeZone = useTimeZone();
  const said = links.links
    .filter((l) => l.respondedAt)
    .flatMap((l) => l.responses.filter((r) => r.candidateId === candidateId).map((r) => ({ ...r, link: l })))
    .at(0);
  if (!said) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-border pt-4">
      <span className="text-body font-semibold text-text">{t('clientSaid', { choice: said.choice })}</span>
      <span className="text-meta text-text-2">
        {t('clientSaidBy', { client: said.link.clientName, date: said.link.respondedAt ?? said.link.sharedAt })}
      </span>
      {said.feedback && <p className="text-body text-text">{said.feedback}</p>}
      {/* AIV-P1-282: "Huda Client will join · suits Tue 9 Dec 10:00–12:00 (Asia/Dubai)". */}
      {said.willJoin && (
        <span className="text-body text-text">
          {[
            t('willJoin', { client: said.link.clientName }),
            ...said.times.map((time) => t('suits', { start: new Date(time.start), end: new Date(time.end), timeZone })),
          ].join(' · ')}
        </span>
      )}
    </div>
  );
}
