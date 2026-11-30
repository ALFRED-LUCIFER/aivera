import { useTranslations } from '@credalent/i18n/react';
import { Button, Card, Input, Label } from '@credalent/ui';
import { useId } from 'react';

// Not on the Settings artboard, which draws only the emailed invitation: with outbound email off the admin copies the
// link and sends it themselves (AIV-P1-205), in the shape of the evidence request's copy-link panel (AIV-P1-204).

export type InviteLinkPanelProps = {
  email: string;
  expiresAt: string;
  url: string;
  copied: 'copied' | 'failed' | null;
  onCopy: () => void;
};

// Focus lands on the link, so the keyboard path to "Copy" is one Tab.
const focusOnOpen = (element: HTMLElement | null) => element?.focus();

/** The single-use invitation link, shown once, with "Copy". */
export function InviteLinkPanel({ email, expiresAt, url, copied, onCopy }: InviteLinkPanelProps) {
  const t = useTranslations('members.link');
  const id = useId();
  return (
    <Card title={t('title', { email })} className="flex max-w-lg flex-col gap-3">
      <p className="text-body">{t('once', { email, expiresAt: new Date(expiresAt) })}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{t('label')}</Label>
        <div className="flex gap-2">
          <Input ref={focusOnOpen} id={id} readOnly value={url} className="flex-1" />
          <Button onClick={onCopy}>{t('copy')}</Button>
        </div>
      </div>
      {/* Mounted empty with the panel: a status region that mounts with its text in it is often not announced. */}
      <output className="block text-meta text-text-2">{copied && t(`copied.${copied}`)}</output>
    </Card>
  );
}
