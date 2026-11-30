// AIV-P1-205: the invitation link is the app's own origin and `/invite?token=…`; it is copied with the Clipboard API
// and never written to browser storage (AGENTS.md 1.2).
// shortcut: the same two lines as features/evidence-requests/services/clipboard.ts (ADR-003 bars importing another
// feature's services); move both to one shared web module when a third feature copies a link.
export const absoluteUrl = (path: string) => new URL(path, window.location.origin).href;
export const copyText = (text: string) => navigator.clipboard.writeText(text);
