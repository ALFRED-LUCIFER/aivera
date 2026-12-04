import { getTranslations } from '@credalent/i18n';
import type { WorkspaceStatus } from '@credalent/workspaces';
import { describe, expect, it } from 'vitest';
import { firstRun, firstRunText } from './firstRun';

// AIV-P1-245: the first call after a recruiter connects ChatGPT or Claude. Synthetic cast only (personas.md).
const t = await getTranslations('en', 'Asia/Dubai');
const ORIGIN = 'https://app.credalent.example';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c001';
const GULF = '0190d4a2-0000-7000-8000-00000000c002';
const ws = (id: string, name: string, status: WorkspaceStatus = 'active') => ({ id, name, status });
const meridian = ws(MERIDIAN, 'Meridian Talent');
const gulf = ws(GULF, 'Gulf Talent Partners');

describe('firstRun: whether a workspace tool runs', () => {
  // SAFETY: mutation check: `if (!active) return 'run'` -> the three no-workspace cases failed
  // SAFETY: mutation check: removed the several-and-not-chosen stop -> both "several, none chosen" cases failed
  // SAFETY: mutation check: dropped the pending_approval stop -> the waiting case failed
  it.each([
    ['no workspace', null, [], false, 'no_workspace'],
    ['no workspace, on a grant that chose one before her membership ended', null, [], true, 'no_workspace'],
    ['an active pointer she is no longer a member of', MERIDIAN, [gulf], true, 'no_workspace'],
    ['one workspace, on a new grant', MERIDIAN, [meridian], false, 'run'],
    ['several, none chosen on this grant', MERIDIAN, [meridian, gulf], false, 'choose_workspace'],
    ['several, chosen on this grant', GULF, [meridian, gulf], true, 'run'],
    [
      'waiting for approval',
      MERIDIAN,
      [ws(MERIDIAN, 'Meridian Talent', 'pending_approval')],
      false,
      'pending_approval',
    ],
    ['not approved', MERIDIAN, [ws(MERIDIAN, 'Meridian Talent', 'rejected')], false, 'rejected'],
    // Its reads run; `authorize` refuses its writes (WorkspacePausedError), in the guard.
    ['paused', MERIDIAN, [ws(MERIDIAN, 'Meridian Talent', 'suspended')], false, 'run'],
    [
      'several, none chosen, the active one waiting: asked first',
      MERIDIAN,
      [ws(MERIDIAN, 'M', 'pending_approval'), gulf],
      false,
      'choose_workspace',
    ],
  ] as const)('%s: %s', (_case, activeId, mine, chosen, expected) => {
    expect(firstRun(activeId, mine, chosen)).toBe(expected);
  });
});

describe('firstRunText: what the chat is told', () => {
  // Scenario: A user with no workspace is sent to create one. The link names no one (no email, name or token).
  it('no workspace: the app\'s own copy and the page that shows "Create your workspace"', () => {
    expect(firstRunText(t, ORIGIN, 'no_workspace', null, [])).toBe(
      'You are signed in and not in a workspace yet. Create your workspace in Credalent: https://app.credalent.example/app\n' +
        'Joining a team instead? Ask your workspace admin to add you to their workspace.',
    );
  });

  // Scenario: Several workspaces are asked about once per grant.
  it('several: names each, the active one marked, and asks which', () => {
    expect(firstRunText(t, ORIGIN, 'choose_workspace', MERIDIAN, [meridian, gulf])).toBe(
      'You are in 2 workspaces: Meridian Talent (active) and Gulf Talent Partners. Which one should I use?',
    );
    expect(firstRunText(t, ORIGIN, 'choose_workspace', GULF, [meridian, gulf, ws('c3', 'Demo')])).toBe(
      'You are in 3 workspaces: Meridian Talent, Gulf Talent Partners (active), and Demo. Which one should I use?',
    );
  });

  it('waiting for approval, and not approved', () => {
    expect(firstRunText(t, ORIGIN, 'pending_approval', MERIDIAN, [])).toBe(
      'A Credalent operator reviews every new workspace before it opens.',
    );
    expect(firstRunText(t, ORIGIN, 'rejected', MERIDIAN, [])).toBe(
      'Credalent did not approve this workspace. Open Credalent to see why: https://app.credalent.example/app',
    );
  });
});
