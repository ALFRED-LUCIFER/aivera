import type { WorkspaceApprovedData, WorkspaceRejectedData } from '../../domain/email.ts';
import {
  Button,
  CopyLink,
  EmailLayout,
  Heading,
  QuotedNote,
  StatusLine,
  Text,
  type LayoutCopy,
} from './components.tsx';
import type { TemplateContext } from './render.ts';

// The creator's "workspace approved" and "not approved" emails (AIV-P2-039), HTML and plain text. No artboard draws them:
// they follow EApproved and EReturned (docs/01-design/artboards) with the operator as sender. The subjects name no person
// and no workspace. Deviations: "Sent by {operator}, Credalent" replaces "Sent by … at {workspace} through Credalent",
// since the operator is not a member of the workspace; nothing is highlighted, because the creator has nothing to provide.
// The rejection has no status line (EReturned's clock icon reads "waiting", which a final decision is not) and no
// button, because there is nothing for the creator to do.

const k = { approved: 'emails.workspaceApproved', rejected: 'emails.workspaceRejected' } as const;

function layoutOf({ t, layout, sender }: TemplateContext, key: (typeof k)[keyof typeof k]): LayoutCopy {
  return {
    ...layout,
    title: t(`${key}.subject`),
    preheader: t(`${key}.preheader`),
    sentBy: t('emails.layout.sentByOperator', { sender: sender.name }),
  };
}

const text = (copy: LayoutCopy, lines: string[]) => [
  ...(copy.devBand ? [copy.devBand, ''] : []),
  copy.sentBy,
  '',
  ...lines,
];

/** To the creator, from the operator who approved it: the workspace is open, with a link into the app. */
export function workspaceApproved(data: WorkspaceApprovedData, context: TemplateContext) {
  const { t, layout, sender } = context;
  const { dir } = layout;
  const copy = layoutOf(context, k.approved);
  const status = t(`${k.approved}.status`);
  const heading = t(`${k.approved}.heading`, { workspace: sender.workspace });
  const body = t(`${k.approved}.body`, { operator: sender.name });
  const button = t(`${k.approved}.button`);

  const element = (
    <EmailLayout copy={copy}>
      <StatusLine dir={dir} status="approved" label={status} detail={sender.workspace} />
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{body}</Text>
      <Button dir={dir} href={data.link}>
        {button}
      </Button>
      <CopyLink dir={dir} label={layout.copyLinkLabel} href={data.link} />
    </EmailLayout>
  );

  const lines = text(copy, [
    `${status} · ${sender.workspace}`,
    '',
    heading.toUpperCase(),
    '',
    body,
    '',
    `${button}:`,
    data.link,
  ]);
  return { subject: copy.title, element, text: lines };
}

/** To the creator, from the operator who decided: not approved, with the operator's reason. */
export function workspaceRejected(data: WorkspaceRejectedData, context: TemplateContext) {
  const { t, layout, sender } = context;
  const { dir } = layout;
  const copy = layoutOf(context, k.rejected);
  const heading = t(`${k.rejected}.heading`, { workspace: sender.workspace });
  const body = t(`${k.rejected}.body`, { operator: sender.name });
  const reasonLabel = t(`${k.rejected}.reasonLabel`);
  const reason = t(`${k.rejected}.quoted`, { reason: data.reason });
  const next = t(`${k.rejected}.next`, { name: sender.shortName });

  const element = (
    <EmailLayout copy={copy}>
      <Heading dir={dir}>{heading}</Heading>
      <Text dir={dir}>{body}</Text>
      <QuotedNote dir={dir} label={reasonLabel} note={reason} />
      <Text dir={dir}>{next}</Text>
    </EmailLayout>
  );

  const lines = text(copy, [heading.toUpperCase(), '', body, '', reasonLabel, reason, '', next]);
  return { subject: copy.title, element, text: lines };
}
