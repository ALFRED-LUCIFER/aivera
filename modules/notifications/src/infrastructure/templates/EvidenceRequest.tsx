import type { EvidenceRequestData } from '../../domain/email.ts';
import { Button, Callout, CopyLink, EmailLayout, Heading, Text, type LayoutCopy } from './components.tsx';
import type { TemplateContext } from './render.ts';

// The "Email: evidence request" artboard (docs/01-design/artboards/EEvidence.dc.html), HTML and plain text.
// Deviation (AIV-P1-039): the artboard's "What to send, by competency" list, with each ask highlighted, is the message
// the recruiter confirmed in the preview, one paragraph per blank-line block: the preview promises the candidate sees
// only that message. Its free text may quote the candidate's own claim, so nothing in it is highlighted (DESIGN.md).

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
  const paragraphs = data.message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{t('emails.evidenceRequest.heading')}</Heading>
      <Text dir={dir}>{intro}</Text>
      {paragraphs.map((paragraph, i) => (
        <Text key={i} dir={dir}>
          {paragraph.split('\n').flatMap((line, j) => (j === 0 ? [line] : [<br key={j} />, line]))}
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
