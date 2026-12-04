import type { ReactNode } from 'react';

/** A 14 px line icon in the text's colour, hidden from assistive technology: its words carry the meaning. */
export const icon = (path: ReactNode) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-3.5 flex-none"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {path}
  </svg>
);
