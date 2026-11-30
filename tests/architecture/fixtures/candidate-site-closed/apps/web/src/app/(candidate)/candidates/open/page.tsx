// The page is guarded, but its metadata is not.
export async function generateMetadata() {
  return { title: 'Jobs' };
}

export default async function Page() {
  candidateSite();
  return null;
}
