import type { AnswerCitation } from '@credalent/assistant';
import type { Route } from 'next';
import Link from 'next/link';

/** One cited source of an answer (AIV-P2-029): a link to the page in this workspace that shows it. */
export function Citation({ citation }: { citation: AnswerCitation }) {
  return (
    <Link
      href={citation.href as Route}
      className="font-medium text-text underline decoration-1 underline-offset-2 hover:decoration-2"
    >
      {citation.label}
    </Link>
  );
}
