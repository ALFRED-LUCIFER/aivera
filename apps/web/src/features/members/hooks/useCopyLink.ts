import { useState } from 'react';
import type { InviteLink } from '../domain/members.ts';
import { absoluteUrl, copyText } from '../services/clipboard.ts';

/** The copy-link panel's controller (AIV-P1-205): turns a link into the panel's props, and remembers whether its copy worked. */
export function useCopyLink() {
  const [copied, setCopied] = useState<{ path: string; outcome: 'copied' | 'failed' } | null>(null);
  return (link: InviteLink) => ({
    ...link,
    url: absoluteUrl(link.path),
    copied: copied?.path === link.path ? copied.outcome : null,
    onCopy: () =>
      void copyText(absoluteUrl(link.path)).then(
        () => setCopied({ path: link.path, outcome: 'copied' }),
        () => setCopied({ path: link.path, outcome: 'failed' }),
      ),
  });
}
