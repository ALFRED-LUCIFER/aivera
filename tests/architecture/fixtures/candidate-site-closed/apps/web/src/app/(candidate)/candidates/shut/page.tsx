export async function generateMetadata() {
  candidateSite();
  return { title: 'Jobs' };
}

export default async function Page() {
  candidateSite();
  return null;
}
