// The meeting link an interview's call runs on (AIV-P1-197, ADR-019): the customer's own Teams, Google Meet or Zoom,
// opened beside Credalent's live page. Pure. A link is personal data's neighbour: it never goes in a log, event, audit
// value or error text, so a refusal says what is wanted, never what was pasted.
import { z } from 'zod';

export const MEETING_URL_MAX = 2000;
export const MEETING_TOOLS = ['teams', 'meet', 'zoom'] as const;
export type MeetingTool = (typeof MEETING_TOOLS)[number];

const EXACT: Record<string, MeetingTool> = {
  'teams.microsoft.com': 'teams',
  'teams.live.com': 'teams',
  'meet.google.com': 'meet',
  'zoom.us': 'zoom',
};

/** The tool a link opens, by its exact host (or a subdomain of zoom.us, as Zoom invitations use); null for any other. */
export function meetingToolOf(link: string): MeetingTool | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname;
  // SAFETY: an exact host or a "." boundary: "evilzoom.us" and "teams.microsoft.com.credalent.example" are refused.
  return EXACT[host] ?? (host.endsWith('.zoom.us') ? 'zoom' : null);
}

/** A meeting link as stored: an https link to Teams, Google Meet or Zoom of at most 2,000 characters. */
export const meetingUrlSchema = z
  .string()
  .trim()
  .max(MEETING_URL_MAX)
  .refine((link) => meetingToolOf(link) !== null, 'meeting_link_refused');
