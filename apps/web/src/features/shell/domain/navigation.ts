// ADR-002 item 4: the one map of recruiter screens. The sidebar and requireScreen() read it; navigation.test.ts fails
// when an entry has no page or a page under /app has no entry.

/** `member`: every role; `recruiter`: admins and recruiters. Hiring owners and interviewers open the desk, their jobs and interviews. */
export type Capability = 'member' | 'recruiter';

export type Screen = {
  id: string;
  path: `/app${string}`;
  capability: Capability;
  /** A feature flag that must be on, or null. */
  flag: string | null;
  /** Linked from the foot of the sidebar instead of the section list. */
  foot?: true;
  /** Linked from the avatar in the top bar, not the sidebar. */
  account?: true;
};

// A section whose screen is not built carries its own flag, off until that ticket ships: it leaves the sidebar and its
// route answers 404 (AIV-P1-095, docs/01-design/screens.md). The screen's ticket removes its flag. None is flagged now:
// the Inbox shipped (AIV-P1-021); Talent pool shows its placeholder on the owner's word (30 Nov 2026, AIV-P1-188);
// Decision packs (AIV-P1-219) and Value dashboard are built.
export const navigation = [
  { id: 'desk', path: '/app', capability: 'member', flag: null },
  { id: 'inbox', path: '/app/inbox', capability: 'recruiter', flag: null },
  { id: 'jobs', path: '/app/jobs', capability: 'member', flag: null },
  { id: 'candidates', path: '/app/candidates', capability: 'recruiter', flag: null },
  { id: 'pool', path: '/app/pool', capability: 'recruiter', flag: null },
  // AIV-P2-002: every role; the interviews contract lists only granted jobs and, to an interviewer, their own.
  { id: 'interviews', path: '/app/interviews', capability: 'member', flag: null },
  { id: 'packs', path: '/app/packs', capability: 'recruiter', flag: null },
  { id: 'value', path: '/app/value', capability: 'recruiter', flag: null },
  // AIV-P1-052: every recruiter reads; only an admin saves.
  { id: 'settings', path: '/app/settings', capability: 'recruiter', flag: null, foot: true },
  // AIV-P1-228: every member's own account page, with the assistants connected as them.
  { id: 'account', path: '/app/account', capability: 'member', flag: null, account: true },
] as const satisfies readonly Screen[];

export type NavigationEntry = (typeof navigation)[number];
export type ScreenId = NavigationEntry['id'];

export const canOpen = (screen: Screen, capabilities: readonly Capability[], flags: ReadonlySet<string>) =>
  capabilities.includes(screen.capability) && (screen.flag === null || flags.has(screen.flag));

/** The section a path belongs to: the longest map path that is the path itself or a parent of it. */
export function activeScreen(pathname: string): ScreenId | undefined {
  return navigation
    .filter(({ path }) => pathname === path || pathname.startsWith(`${path}/`))
    .toSorted((a, b) => b.path.length - a.path.length)[0]?.id;
}
