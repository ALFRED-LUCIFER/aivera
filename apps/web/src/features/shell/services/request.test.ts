import { describe, expect, it, vi } from 'vitest';
import { mayOpen, requireScreen, switcherWorkspaces } from './request.ts';
import { setTheme } from './theme.ts';

const cookieSet = vi.fn();
vi.mock('next/headers', () => ({ cookies: async () => ({ set: cookieSet }) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const flags = vi.hoisted(() => new Set<string>());
vi.mock('@/server/flags', () => ({ enabledFlags: () => flags }));

const membership = vi.fn();
const listMyWorkspaces = vi.fn();
vi.mock('@/server/workspace', () => ({
  currentMembership: () => membership(),
  getWorkspaces: () => ({ listMyWorkspaces }),
}));
vi.mock('@/server/auth', () => ({ getSessionUserId: async () => 'nadia' }));

describe('requireScreen', () => {
  it('lets a recruiter open a mapped screen', async () => {
    membership.mockResolvedValueOnce({ name: 'Alex Recruiter', role: 'recruiter', synthetic: true });
    expect(await requireScreen('desk')).toMatchObject({ initials: 'AR', workspace: { synthetic: true } });
  });

  it('is a 404 with no workspace', async () => {
    membership.mockResolvedValueOnce(null);
    await expect(requireScreen('desk')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  // SAFETY: mutation check: gave every role the recruiter capability in shellMember -> this test failed (settings opened)
  it('hiring owners and interviewers open the desk, jobs and interviews, and 404 on the recruiter-only screens (AIV-P1-091)', async () => {
    for (const role of ['hiring_owner', 'interviewer'] as const) {
      for (const screen of ['desk', 'jobs', 'interviews'] as const) {
        membership.mockResolvedValueOnce({ name: 'Lina Panel', role, synthetic: true });
        expect(await requireScreen(screen)).toMatchObject({ initials: 'LP' });
      }
      membership.mockResolvedValueOnce({ name: 'Lina Panel', role, synthetic: true });
      await expect(requireScreen('settings')).rejects.toThrow('NEXT_NOT_FOUND');
    }
  });

  // AIV-P1-188: with no flag left on these three, the recruiter capability is the only server-side control.
  // SAFETY: mutation check: changed the pool entry's capability to member -> this test failed (pool opened for a hiring owner)
  it('Talent pool, Decision packs and Value dashboard open for a recruiter and 404 for a member-only role', async () => {
    for (const screen of ['pool', 'packs', 'value'] as const) {
      membership.mockResolvedValueOnce({ name: 'Alex Recruiter', role: 'recruiter', synthetic: true });
      expect(await requireScreen(screen)).toMatchObject({ initials: 'AR' });
      for (const role of ['hiring_owner', 'interviewer'] as const) {
        membership.mockResolvedValueOnce({ name: 'Lina Panel', role, synthetic: true });
        await expect(requireScreen(screen), `${screen} ${role}`).rejects.toThrow('NEXT_NOT_FOUND');
      }
    }
  });
});

describe('mayOpen', () => {
  it('answers like requireScreen: Candidates for a recruiter, not for an interviewer or with no workspace (AIV-P1-048)', async () => {
    membership.mockResolvedValueOnce({ name: 'Alex Recruiter', role: 'recruiter', synthetic: true });
    expect(await mayOpen('candidates')).toBe(true);
    membership.mockResolvedValueOnce({ name: 'Lina Panel', role: 'interviewer', synthetic: true });
    expect(await mayOpen('candidates')).toBe(false);
    membership.mockResolvedValueOnce(null);
    expect(await mayOpen('candidates')).toBe(false);
  });
});

describe('Scenario: A flag turns a section on (AIV-P1-095)', () => {
  const recruiter = { name: 'Alex Recruiter', role: 'recruiter', synthetic: true };

  // SAFETY: mutation check: removed the canOpen check from requireScreen -> this test failed
  it('a section with its flag off is a 404 by direct address, and opens once the flag is on', async () => {
    membership.mockResolvedValueOnce(recruiter);
    await expect(requireScreen('inbox')).rejects.toThrow('NEXT_NOT_FOUND');
    flags.add('inbox');
    membership.mockResolvedValueOnce(recruiter);
    expect(await requireScreen('inbox')).toMatchObject({ initials: 'AR' });
    flags.delete('inbox');
  });
});

describe('Scenario: Dark theme persists without a flash (cookie)', () => {
  // SAFETY: mutation check: set the raw theme instead of parseTheme(theme) -> this test failed
  it('stores light or dark only, for a year, httpOnly', async () => {
    await setTheme('dark');
    await setTheme('<script>');
    expect(cookieSet.mock.calls.map(([name, value]) => [name, value])).toEqual([
      ['theme', 'dark'],
      ['theme', 'light'],
    ]);
    expect(cookieSet.mock.calls[0]?.[2]).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax' });
  });
});

describe('switcherWorkspaces (AIV-P1-055)', () => {
  const member = { workspace: { id: 'own', name: 'Nadia Freelance', synthetic: true, status: 'active' } } as Parameters<
    typeof switcherWorkspaces
  >[0];
  const own = { id: 'own', name: 'Nadia Freelance', type: 'in_house', role: 'admin' };
  const gulf = { id: 'gulf', name: 'Gulf Talent Partners', type: 'agency', role: 'recruiter' };

  it('Scenario: The switcher lists my workspaces, the current one marked, for the session user', async () => {
    listMyWorkspaces.mockResolvedValueOnce([own, gulf]);
    expect(await switcherWorkspaces(member)).toEqual([
      { id: 'own', name: 'Nadia Freelance', role: 'admin', current: true },
      { id: 'gulf', name: 'Gulf Talent Partners', role: 'recruiter', current: false },
    ]);
    expect(listMyWorkspaces).toHaveBeenLastCalledWith('nadia');
  });

  it('Scenario: One workspace, no switcher', async () => {
    listMyWorkspaces.mockResolvedValueOnce([own]);
    expect(await switcherWorkspaces(member)).toBeNull();
  });
});
