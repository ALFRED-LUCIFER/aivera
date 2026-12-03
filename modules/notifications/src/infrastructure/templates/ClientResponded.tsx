import type { ClientRespondedData } from '../../domain/email.ts';
import { Button, Callout, CopyLink, EmailLayout, Heading, StatusLine, Text, type LayoutCopy } from './components.tsx';
import type { TemplateContext } from './render.ts';

// To the recruiter who shared a decision pack, when the client sent their choices (AIV-P2-015). No artboard draws it:
// it follows EApproved (docs/01-design/artboards/EApproved.dc.html), a status line, the heading, one paragraph, a note
// and the button. The job and the client's name only: what the client chose, and any candidate's evidence, stay in the
// pack behind sign-in.

export function clientResponded(data: ClientRespondedData, { t, layout }: TemplateContext) {
  const { dir } = layout;
  const k = 'emails.clientResponded';
  const copy: LayoutCopy = {
    ...layout,
    title: t(`${k}.subject`, { jobTitle: data.jobTitle }),
    preheader: t(`${k}.preheader`, { client: data.client }),
  };
  const status = t(`${k}.status`);
  const heading = t(`${k}.heading`, { jobTitle: data.jobTitle });
  const body = t(`${k}.body`, { client: data.client, jobTitle: data.jobTitle });
  const callout = t(`${k}.callout`);
  const button = t(`${k}.button`);

  const element = (
    <EmailLayout copy={copy}>
      <StatusLine dir={dir} status="approved" label={status} detail={data.jobTitle} />
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{body}</Text>
      <Callout dir={dir}>{callout}</Callout>
      <Button dir={dir} href={data.link}>
        {button}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
    </EmailLayout>
  );

  const text = [
    ...(layout.devBand ? [layout.devBand, ''] : []),
    layout.sentBy,
    '',
    `${status} · ${data.jobTitle}`,
    '',
    heading.toUpperCase(),
    '',
    body,
    '',
    `${layout.noteLabel} ${callout}`,
    '',
    `${button}:`,
    data.link,
  ];
  return { subject: copy.title, element, text };
}
