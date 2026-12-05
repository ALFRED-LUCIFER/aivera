// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PackPage } from '@/features/decision-pack/domain/pack.ts';
import { PackClient } from './PackClient.tsx';

// AIV-P2-012: "Record the decision" on the pack, with its controller; the server action and the router are faked. The
// recorder's authority and the stored decisions are proven against PostgreSQL in tests/integration. Synthetic cast.
const fake = vi.hoisted(() => ({ record: vi.fn(), hire: vi.fn(), refresh: vi.fn() }));
vi.mock('@/features/decision-pack/services/recordDecisions.ts', () => ({ recordDecisions: fake.record }));
vi.mock('@/features/decision-pack/services/recordHire.ts', () => ({ recordHire: fake.hire }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: fake.refresh }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const [JOB, PACK, SARA, ARJUN, HUDA] = [id(1), id(2), id(21), id(22), id(23)];
const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
const WHY = 'Strong on the two heaviest competencies.';
const HUDA_WHY = 'Mandatory product judgement evidence requested first.';
const ARJUN_WHY = 'Retrieval evidence is short of the level needed.';
const decidedAt = new Date('2026-11-18T09:30:00.000Z');
beforeEach(() => fake.record.mockResolvedValue({ ok: true, decidedAt }));

const pack = (over: Partial<PackPage> = {}): PackPage => ({
  jobId: JOB,
  packId: PACK,
  name: 'Round 2 shortlist',
  job: 'Senior AI Engineer',
  client: null,
  preparedAt: new Date('2026-11-17T08:00:00.000Z'),
  rubricVersion: 2,
  role: null,
  members: [SARA, ARJUN, HUDA].map((candidateId, i) => ({
    candidateId,
    name: NAMES[i] ?? null,
    backedScore: 68,
    upperBound: 84,
    added: null,
    // Credalent recommends advancing Sara: it must not pre-select her decision.
    summary: {
      status: 'ready',
      summary: {
        strengths: [],
        risks: [],
        round1: null,
        recommendation: { action: 'advance', focus: null, citations: [] },
      },
    },
    decision: null,
    facts: null,
  })),
  others: 2,
  mayDecide: true,
  note: null,
  mayPrepare: false,
  decided: null,
  hires: [],
  ...over,
});
const show = (page: PackPage) =>
  render(
    <IntlProvider {...intl}>
      <PackClient pack={page} />
    </IntlProvider>,
  );
const group = (name: string) => screen.getByRole('radiogroup', { name: `Your decision for ${name}` });
const choose = (name: string, option: string) =>
  userEvent.click(within(group(name)).getByRole('radio', { name: option }));

describe('Scenario: Record decisions', () => {
  it('nothing is chosen at first, even where Credalent recommends advancing', () => {
    show(pack());
    for (const name of NAMES)
      expect(
        within(group(name))
          .getAllByRole('radio')
          .map((r) => (r as HTMLInputElement).checked),
      ).toEqual([false, false, false]);
    expect(screen.getByText(/No candidate is contacted until you send a message yourself\./)).toBeTruthy();
  });

  // SAFETY: mutation check: onRecord opened the preview without the undecided() check -> this test failed (preview shown)
  it('Scenario: Every candidate needs a choice: nothing for Huda, "Record decisions" says so and records nothing', async () => {
    show(pack());
    await choose('Sara Al Qahtani', 'Advance to Round 2');
    await choose('Arjun Menon', 'Advance to Round 2');
    await userEvent.click(screen.getByRole('button', { name: 'Record decisions' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose a decision for Huda Al Mansoori');
    expect(group('Huda Al Mansoori').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('region', { name: /^Preview/ })).toBeNull();
    expect(fake.record).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: dropped `|| Boolean(record?.recordedAt)` from readOnly in DecisionPack -> this test failed (choices editable before the refresh)
  it('advance for all three, previewed with each stage and a reason for each, then recorded once on Confirm', async () => {
    const { rerender } = show(pack());
    for (const name of NAMES) await choose(name, 'Advance to Round 2');
    await userEvent.click(screen.getByRole('button', { name: 'Record decisions' }));
    const preview = screen.getByRole('region', { name: 'Preview: record 3 decisions' });
    expect(within(preview).getAllByText('Advance to Round 2. The stage becomes Round 2 shortlist.')).toHaveLength(3);
    expect(preview.textContent).toContain('Nothing changes until you confirm.');
    // One primary button in view: "Record decisions" gives way to the preview's Confirm.
    expect(screen.queryByRole('button', { name: 'Record decisions' })).toBeNull();
    const confirm = within(preview).getByRole('button', { name: 'Record 3 decisions' });
    // AIV-P1-272: each candidate has their own reason field; the starting reason is copied only on request, and only
    // into the reasons still empty. AIV-P1-172 "Give a reason waits for the person": no error on opening.
    const reason = (name: string) => within(preview).getByRole('textbox', { name: `Reason for ${name}` });
    expect(NAMES.map((name) => (reason(name) as HTMLTextAreaElement).value)).toEqual(['', '', '']);
    expect(within(preview).queryByRole('alert')).toBeNull();
    await userEvent.type(reason('Huda Al Mansoori'), HUDA_WHY);
    await userEvent.type(
      within(preview).getByRole('textbox', { name: 'Starting reason for everyone (optional)' }),
      WHY,
    );
    expect((reason('Sara Al Qahtani') as HTMLTextAreaElement).value).toBe('');
    // SAFETY: mutation check: dropped the missing-reason return from onConfirm -> this test failed (recorded with no reason)
    await userEvent.click(confirm);
    expect(
      within(preview)
        .getAllByRole('alert')
        .map((alert) => alert.textContent),
    ).toEqual(['Give a reason for Sara Al Qahtani', 'Give a reason for Arjun Menon']);
    expect(reason('Sara Al Qahtani').getAttribute('aria-describedby')).toBe(
      within(preview).getByText('Give a reason for Sara Al Qahtani').id,
    );
    expect(document.activeElement).toBe(reason('Sara Al Qahtani'));
    expect(fake.record).not.toHaveBeenCalled();
    await userEvent.click(within(preview).getByRole('button', { name: 'Copy to each reason' }));
    expect(NAMES.map((name) => (reason(name) as HTMLTextAreaElement).value)).toEqual([WHY, WHY, HUDA_WHY]);
    expect(within(preview).queryByRole('alert')).toBeNull();
    await userEvent.clear(reason('Arjun Menon'));
    await userEvent.type(reason('Arjun Menon'), ARJUN_WHY);
    await userEvent.click(confirm);
    expect(fake.record).toHaveBeenCalledTimes(1);
    expect(fake.record).toHaveBeenCalledWith({
      packId: PACK,
      decisions: [
        { candidateId: SARA, decision: 'advance', reason: WHY },
        { candidateId: ARJUN, decision: 'advance', reason: ARJUN_WHY },
        { candidateId: HUDA, decision: 'advance', reason: HUDA_WHY },
      ],
    });
    expect(fake.refresh).toHaveBeenCalled();
    // Before the page is read again: the confirmation, the choices read-only as recorded, and no way to record twice.
    expect(screen.getByRole('status').textContent).toBe(
      'Decisions recorded by you on 18 Nov 2026 and added to the audit trail. Schedule Round 2 interviews',
    );
    for (const name of NAMES) {
      const advance = within(group(name)).getByRole('radio', { name: 'Advance to Round 2' });
      expect([(advance as HTMLInputElement).checked, advance.matches(':disabled')]).toEqual([true, true]);
    }
    expect(screen.queryByRole('button', { name: 'Record decisions' })).toBeNull();
    // The page re-reads the decided pack.
    rerender(
      <IntlProvider {...intl}>
        <PackClient
          pack={pack({
            decided: { by: 'Hassan Haddad', at: decidedAt },
            members: pack().members.map((m) => ({ ...m, decision: 'advance' })),
          })}
        />
      </IntlProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Decisions recorded by you on 18 Nov 2026 and added to the audit trail. Schedule Round 2 interviews',
    );
    expect(screen.getByRole('link', { name: 'Schedule Round 2 interviews' }).getAttribute('href')).toBe(
      `/app/jobs/${JOB}/interviews`,
    );
  });

  it('do not advance and hold say what happens to the stage; a refused record keeps the preview and says nothing was recorded', async () => {
    fake.record.mockResolvedValue({ ok: false, error: 'failed' });
    show(pack());
    await choose('Sara Al Qahtani', 'Advance to Round 2');
    await choose('Arjun Menon', 'Do not advance');
    await choose('Huda Al Mansoori', 'Hold');
    await userEvent.click(screen.getByRole('button', { name: 'Record decisions' }));
    const preview = screen.getByRole('region', { name: 'Preview: record 3 decisions' });
    expect(within(preview).getByText('Do not advance. The stage becomes Not advanced.')).toBeTruthy();
    expect(within(preview).getByText('Hold. The stage stays as it is.')).toBeTruthy();
    await userEvent.type(within(preview).getByRole('textbox', { name: /^Starting reason/ }), WHY);
    await userEvent.click(within(preview).getByRole('button', { name: 'Copy to each reason' }));
    await userEvent.click(within(preview).getByRole('button', { name: 'Record 3 decisions' }));
    expect(within(preview).getByRole('alert').textContent).toBe(
      'That did not go through. Nothing was recorded. Try again.',
    );
    expect(fake.refresh).not.toHaveBeenCalled();
  });
});

describe('Scenario: Who may record (AIV-P1-217)', () => {
  it('a hiring owner or an interviewer sees the choices read-only with the reason, and no way to record', () => {
    show(pack({ mayDecide: false }));
    for (const name of NAMES)
      expect(
        within(group(name))
          .getAllByRole('radio')
          .every((r) => r.matches(':disabled')),
      ).toBe(true);
    expect(screen.getByText("Only the job's recruiters and admins can record decisions.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record decisions' })).toBeNull();
  });

  it('a recruiter or an admin, on a job with or without a hiring owner, gets the choices directly, with no "Record decisions yourself"', () => {
    show(pack());
    expect(screen.getByText(/^You record the decision for this job\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record decisions' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record decisions yourself' })).toBeNull();
  });
});

describe('Scenario: Already decided', () => {
  it('reopened, the decisions are read-only, each shown, with who recorded them and when', () => {
    show(
      pack({
        decided: { by: 'Hassan Haddad', at: decidedAt },
        members: pack().members.map((m, i) => ({ ...m, decision: i === 1 ? 'do_not_advance' : 'advance' })),
      }),
    );
    const arjun = within(group('Arjun Menon')).getByRole('radio', { name: 'Do not advance' }) as HTMLInputElement;
    expect([arjun.checked, arjun.matches(':disabled')]).toEqual([true, true]);
    expect(
      (within(group('Sara Al Qahtani')).getByRole('radio', { name: 'Advance to Round 2' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      screen.getByText(/^Decisions recorded by Hassan Haddad on 18 Nov 2026 and added to the audit trail\./),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record decisions' })).toBeNull();
  });
});

// AIV-P2-032: "Record the hire" once the pack is decided.
const decided = (over: Partial<PackPage> = {}) =>
  pack({
    decided: { by: 'Hassan Al Amiri', at: decidedAt },
    members: pack().members.map((m, i) => ({ ...m, decision: i === 0 ? 'advance' : 'hold' })),
    ...over,
  });

describe('Scenario: Recording a hire makes the metric observed', () => {
  it('the recruiter records Sara hired after a preview with a reason, by keyboard', async () => {
    fake.hire.mockResolvedValue({ ok: true });
    show(decided());
    const user = userEvent.setup();
    // Only the advanced member is offered; nothing is recorded before the confirm.
    expect(screen.queryByRole('button', { name: 'Record hire for Arjun Menon' })).toBeNull();
    screen.getByRole('button', { name: 'Record hire for Sara Al Qahtani' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Preview: record Sara Al Qahtani as hired')).toBeTruthy();
    expect(fake.hire).not.toHaveBeenCalled();
    // AIV-P1-290: the reason starts from an editable default; the person replaces it.
    const reason = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Reason, recorded in the audit trail with the hire',
    });
    expect(reason.value).toBe('Hired for Senior AI Engineer');
    await user.clear(reason);
    await user.keyboard('Offer accepted after Round 2.');
    await user.click(screen.getByRole('button', { name: 'Record hire' }));
    expect(fake.hire).toHaveBeenCalledWith({
      packId: PACK,
      candidateId: SARA,
      reason: 'Offer accepted after Round 2.',
    });
    expect(fake.refresh).toHaveBeenCalled();
  });

  it('a recorded hire reads who recorded it and when', () => {
    show(decided({ hires: [{ candidateId: SARA, by: 'Hassan Al Amiri', at: decidedAt }] }));
    expect(screen.getByText('Sara Al Qahtani: hired. Recorded by Hassan Al Amiri on 18 Nov 2026.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Record hire/ })).toBeNull();
  });

  it('a hiring owner or an interviewer reads it only', () => {
    show(decided({ mayDecide: false }));
    expect(screen.getByText("Only the job's recruiters and admins can record a hire.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Record hire/ })).toBeNull();
  });
});
