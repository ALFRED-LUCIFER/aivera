import type { EvidenceRequestData, EvidenceRequestReminderData } from '../../domain/email.ts';
import { Button, Callout, CopyLink, EmailLayout, Heading, QuotedNote, Text, type LayoutCopy } from './components.tsx';
import type { TemplateContext } from './render.ts';

// The "Email: evidence request" artboard (docs/01-design/artboards/EEvidence.dc.html), HTML and plain text.
// Deviation (AIV-P1-039): the artboard's "What to send, by competency" list, with each ask highlighted, is the message
// the recruiter confirmed in the preview, one paragraph per blank-line block: the preview promises the candidate sees
// only that message. Its free text may quote the candidate's own claim, so nothing in it is highlighted (DESIGN.md).

const paragraphsOf = (message: string) =>
  message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
const lines = (paragraph: string) =>
  paragraph.split('\n').flatMap((line, j) => (j === 0 ? [line] : [<br key={j} />, line]));

export function evidenceRequest(data: EvidenceRequestData, { t, layout, sender }: TemplateContext) {
  const dir = layout.dir;
  const copy: LayoutCopy = {
    ...layout,
    title: t('emails.evidenceRequest.subject', { jobTitle: data.jobTitle }),
    preheader: t('emails.evidenceRequest.preheader'),
  };
  const intro = t('emails.evidenceRequest.intro', {
    recruiter: sender.name,
    workspace: sender.workspace,
    jobTitle: data.jobTitle,
  });
  const questions = t('emails.evidenceRequest.questions', { name: sender.shortName });
  const paragraphs = paragraphsOf(data.message);

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{t('emails.evidenceRequest.heading')}</Heading>
      <Text dir={dir}>{intro}</Text>
      {paragraphs.map((paragraph, i) => (
        <Text key={i} dir={dir}>
          {lines(paragraph)}
        </Text>
      ))}
      <Callout dir={dir}>{t('emails.evidenceRequest.callout')}</Callout>
      <Button dir={dir} href={data.link}>
        {t('emails.evidenceRequest.button')}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
      <Text dir={dir}>{questions}</Text>
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    t('emails.evidenceRequest.heading').toUpperCase(),
    '',
    intro,
    '',
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    `${layout.noteLabel} ${t('emails.evidenceRequest.callout')}`,
    '',
    `${t('emails.evidenceRequest.button')}:`,
    data.link,
    '',
    questions,
  ];

  return { subject: copy.title, element, text };
}

// The "Email: evidence request reminder" artboard (docs/01-design/artboards/EEvRemind.dc.html), HTML and plain text.
// Deviations (AIV-P1-040): "The original request" quotes the message the recruiter confirmed (see above), not a list
// of asks; the preheader says the request "is still open", not "from two days ago", as the spacing is a policy value;
// the last reminder closes with "This is the last reminder", which the artboard (a first reminder) does not draw.
export function evidenceRequestReminder(data: EvidenceRequestReminderData, { t, layout, sender }: TemplateContext) {
  const dir = layout.dir;
  const copy: LayoutCopy = {
    ...layout,
    title: t('emails.evidenceRequestReminder.subject', { jobTitle: data.jobTitle }),
    preheader: t('emails.evidenceRequestReminder.preheader'),
  };
  const intro = t('emails.evidenceRequestReminder.intro', {
    recruiter: sender.name,
    workspace: sender.workspace,
    sentAt: data.sentAt,
  });
  const original = t('emails.evidenceRequestReminder.original');
  const closing = t(data.last ? 'emails.evidenceRequestReminder.last' : 'emails.evidenceRequestReminder.more', {
    name: sender.shortName,
  });
  const paragraphs = paragraphsOf(data.message);

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{t('emails.evidenceRequestReminder.heading')}</Heading>
      <Text dir={dir}>{intro}</Text>
      <QuotedNote
        dir={dir}
        label={original}
        note={paragraphs.map((paragraph, i) => (
          <p key={i} style={{ margin: i === 0 ? 0 : '12px 0 0' }}>
            {lines(paragraph)}
          </p>
        ))}
      />
      <Button dir={dir} href={data.link}>
        {t('emails.evidenceRequest.button')}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
      <Text dir={dir}>{closing}</Text>
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    t('emails.evidenceRequestReminder.heading').toUpperCase(),
    '',
    intro,
    '',
    original,
    ...paragraphs.flatMap((paragraph) => [paragraph, '']),
    `${t('emails.evidenceRequest.button')}:`,
    data.link,
    '',
    closing,
  ];

  return { subject: copy.title, element, text };
}
