// Checks pilot mode but still serves the page: only the (candidate) layout's metadata may use this form.
export default async function Page() {
  if (pilotMode()) return null;
  return null;
}
