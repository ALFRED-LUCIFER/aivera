// AIV-P1-204: the link to copy is the app's own origin and the portal path; it is copied with the Clipboard API and
// never written to browser storage (AGENTS.md 1.2).
export const absoluteUrl = (path: string) => new URL(path, window.location.origin).href;
export const copyText = (text: string) => navigator.clipboard.writeText(text);
