import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { Inbox } from '@/features/inbox/components/Inbox.tsx';
import { PageHeader } from '@/features/shell/components/PageHeader.tsx';

export default async function InboxLoading() {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  return (
    <>
      <PageHeader title={t('shell.nav.inbox')} />
      <Inbox view={{ status: 'loading' }} />
    </>
  );
}
