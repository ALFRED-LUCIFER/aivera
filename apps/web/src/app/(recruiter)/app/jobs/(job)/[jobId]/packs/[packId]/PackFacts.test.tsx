// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PackPage, SaveResult } from '@/features/decision-pack/domain/pack.ts';
import { useMemberFactsController } from '@/features/decision-pack/hooks/useMemberFactsController.ts';
import { usePackNoteController } from '@/features/decision-pack/hooks/usePackNoteController.ts';
import { MemberFacts, PackNote } from '@/features/decision-pack/components/PackFacts.tsx';

// AIV-P1-174: the recruiter's note and the "what you know" dialog with their controllers. Synthetic cast and ids only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const [PACK, SARA] = [id(2), id(21)];
const sara = (facts: PackPage['members'][number]['facts'] = null) => ({ candidateId: SARA, facts });

function Facts({ facts, save }: { facts?: PackPage['members'][number]['facts']; save: () => Promise<SaveResult> }) {
  const member = sara(facts ?? null);
  const view = useMemberFactsController(
    { packId: PACK, members: [member as PackPage['members'][number]] },
    {
      setMemberFacts: save,
    },
  );
  return <MemberFacts view={view} member={member} name="Sara Al Qahtani" />;
}
function Note({ save }: { save: () => Promise<SaveResult> }) {
  return <PackNote view={usePackNoteController({ packId: PACK, note: null }, { setPackNote: save })} />;
}
const show = (ui: React.ReactNode) => render(<IntlProvider {...intl}>{ui}</IntlProvider>);

describe('MemberFacts', () => {
  it('sends Sara’s facts with the salary in minor units, and says it is not checked by Credalent', async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    show(<Facts save={save} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add what you know about Sara Al Qahtani' }));
    const dialog = screen.getByRole('dialog', { name: 'What you know about Sara Al Qahtani' });
    expect(within(dialog).getByText('Shown to the hiring owner as not checked by Credalent.')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Notice period, in days'), '30');
    await user.type(within(dialog).getByLabelText('From'), '35000');
    await user.type(within(dialog).getByLabelText('To'), '45000');
    await user.type(within(dialog).getByLabelText('Location'), 'Dubai');
    await user.type(within(dialog).getByLabelText('Languages'), 'English, Arabic');
    await user.type(within(dialog).getByLabelText('Free for interview'), 'Weekdays after 4 pm');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith({
      packId: PACK,
      candidateId: SARA,
      facts: {
        notice: 30,
        salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' },
        location: 'Dubai',
        languages: ['English', 'Arabic'],
        availability: 'Weekdays after 4 pm',
      },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says why a value is refused, by field, and sends nothing', async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    show(<Facts save={save} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add what you know/ }));
    await user.type(screen.getByLabelText('Notice period, in days'), '200');
    await user.type(screen.getByLabelText('From'), '45000');
    await user.type(screen.getByLabelText('To'), '35000');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Give whole days from 0 to 180.')).toBeTruthy();
    expect(screen.getByText(/Give both amounts, more than 0, the lower one first/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it('Scenario: a failed save keeps what she typed and says "Could not save. Try again."', async () => {
    const save = vi.fn(async () => ({ ok: false, error: 'failed' }) as const);
    show(<Facts save={save} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Add what you know/ }));
    await user.type(screen.getByLabelText('Location'), 'Dubai');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Could not save. Try again.');
    expect((screen.getByLabelText('Location') as HTMLInputElement).value).toBe('Dubai');
  });

  it('reads "Edit what you know" once something is stored, filled from it; emptied amounts send no salary', async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    show(
      <Facts
        save={save}
        facts={{
          notice: 0,
          salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'SAR' },
          location: null,
          languages: [],
          availability: null,
        }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit what you know about Sara Al Qahtani' }));
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('45000');
    expect((screen.getByLabelText('Currency') as HTMLSelectElement).value).toBe('SAR');
    await user.clear(screen.getByLabelText('From'));
    await user.clear(screen.getByLabelText('To'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ facts: expect.objectContaining({ notice: 0, salary: null }) }),
    );
  });
});

describe('PackNote', () => {
  it('saves the note and says it is shown as not checked; a failure keeps the text', async () => {
    const save = vi.fn<() => Promise<SaveResult>>(async () => ({ ok: false, error: 'failed' }));
    show(<Note save={save} />);
    const user = userEvent.setup();
    const field = screen.getByLabelText('Note for the hiring owner');
    expect(screen.getByText('Shown to the hiring owner as not checked by Credalent.')).toBeTruthy();
    await user.type(field, 'Huda needs a Sunday slot.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(screen.getByRole('alert').textContent).toBe('Could not save. Try again.');
    expect((field as HTMLTextAreaElement).value).toBe('Huda needs a Sunday slot.');
    save.mockResolvedValueOnce({ ok: true });
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(screen.getByText('Note saved.')).toBeTruthy();
    expect(save).toHaveBeenLastCalledWith({ packId: PACK, note: 'Huda needs a Sunday slot.' });
  });

  it('shows the refused limit by its message', async () => {
    const save = vi.fn(
      async () => ({ ok: false, error: 'invalid', field: 'note', message: 'decisionPack.note.max' }) as const,
    );
    show(<Note save={save} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Note for the hiring owner'), 'A note');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(screen.getByRole('alert').textContent).toBe('Keep the note to 1,000 characters.');
  });
});
