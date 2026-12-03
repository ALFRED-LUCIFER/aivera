import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { Metadata } from 'next';
import { DeleteLinkInvalid } from '@/features/delete-data/components/DeleteDataPage.tsx';
import { deleteDataAllowed } from '@/features/delete-data/services/limit.ts';
import { verifyDeleteLink } from '@/features/delete-data/services/verifyDeleteLink.ts';
import { DeleteData } from './DeleteData.tsx';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations(defaultLocale, defaultTimeZone))('deleteData.title') };
}

// Public (AIV-P2-090): the "Ask us to delete your data" link in a candidate's email. The signed token in the path is
// the only credential. Opening it records nothing, as mail scanners open links; a changed link shows nothing of whose.
export default async function DeleteDataRoute({ params }: PageProps<'/l/delete/[token]'>) {
  const { token } = await params;
  if (!(await deleteDataAllowed()) || !verifyDeleteLink(token)) return <DeleteLinkInvalid />;
  return <DeleteData token={token} />;
}
