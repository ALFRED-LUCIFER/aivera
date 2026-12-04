import type { Role, WorkspaceStatus } from '@credalent/workspaces';
import type { Capability } from './navigation.ts';

export type Member = {
  name: string;
  initials: string;
  capabilities: readonly Capability[];
  workspace: { id: string; name: string; synthetic: boolean; status: WorkspaceStatus };
};

/** One workspace in the top bar's switcher (AIV-P1-055); `current` marks the one open. */
export type SwitcherOption = { id: string; name: string; role: Role; current: boolean };

/** The switcher's options, or null with fewer than two workspaces: the top bar then shows only the name. */
export const switcherOptions = (
  currentId: string,
  mine: readonly { id: string; name: string; role: Role }[],
): SwitcherOption[] | null =>
  mine.length > 1 ? mine.map(({ id, name, role }) => ({ id, name, role, current: id === currentId })) : null;

/**
 * The shell's view of a member. Everyone opens the desk and the jobs they are granted; only admins and recruiters get
 * the other recruiter screens. The server still authorises every action (job.view and the job grants decide).
 */
export function shellMember({
  name,
  role,
  workspaceId,
  workspaceName,
  synthetic,
  status,
}: {
  name: string;
  role: Role;
  workspaceId: string;
  workspaceName: string;
  synthetic: boolean;
  status: WorkspaceStatus;
}): Member {
  const capabilities: Capability[] = role === 'admin' || role === 'recruiter' ? ['member', 'recruiter'] : ['member'];
  return {
    name,
    initials: initials(name),
    capabilities,
    workspace: { id: workspaceId, name: workspaceName, synthetic, status },
  };
}

export type Theme = 'light' | 'dark';
export const themeCookie = 'theme';
/** Anything but "dark" is light, so a tampered cookie cannot put another value into data-theme. */
export const parseTheme = (value: unknown): Theme => (value === 'dark' ? 'dark' : 'light');

/** Up to two initials for an avatar disc: "Alex Recruiter" -> "AR". */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
