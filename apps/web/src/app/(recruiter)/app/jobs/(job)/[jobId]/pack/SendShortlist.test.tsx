// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SendPage, ShortlistRow } from '@/features/decision-pack/domain/send.ts';
import { useSendShortlistController } from '@/features/decision-pack/hooks/useSendShortlistController.ts';
import { SendShortlist } from '@/features/decision-pack/components/SendShortlist.tsx';

// AIV-P1-268: "Send the shortlist" with its controller; the server actions and the router are faked. The send, the
// undo and the reminder are proven against PostgreSQL in tests/integration/src/send-shortlist.test.ts. Synthetic cast
// only (personas.md, epic #958's mapping).
const fake = vi.hoisted(() => ({ send: vi.fn(), undo: vi.fn(), revoke: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: fake.refresh }) }));

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const person = (n: number, name: string, match: number, verified: number, suggestion: ShortlistRow['suggestion']) => ({
  candidateId: id(n),
  name,
  match,
  verified,
  atLevel: { met: 7, of: 11 },
  strengths: [],
  gap: null,
  suggestion,
});
const ROWS = [
  person(1, 'Priya Nair', 82, 72, 'interview'),
  person(2, 'Daniel Novak', 75, 56, 'interview'),
  person(3, 'Hessa Al Mazrouei', 75, 52, 'interview'),
  person(4, 'Fatima Al Hammadi', 75, 49, 'verifyFirst'),
  person(5, 'Omar Haddad', 40, 20, 'moreEvidence'),
];
const page = (over: Partial<SendPage> = {}): SendPage => ({
  jobId: id(9),
  job: 'QA Automation Engineer',
  client: 'Falcon Pay',
  location: 'Dubai',
  applicants: 21,
  rows: ROWS,
  recipient: { name: 'Huda Client', email: 'huda@example.com' },
  answerBy: ['2026-12-08', '2026-12-09', '2026-12-11'],
  outbound: true,
  workspace: 'Gulf Talent Partners',
  sender: 'Layla Haddad',
  sent: null,
  earlier: [],
  ...over,
});

function Harness({ value }: { value: SendPage }) {
  const view = useSendShortlistController(value, {
    sendShortlist: fake.send,
    undoSend: fake.undo,
    revokeClientLink: fake.revoke,
  });
  return (
    <SendShortlist page={value} view={view} branding={{ name: 'Gulf Talent Partners', logoSrc: null, accent: 'ink' }} />
  );
}
const show = (value = page()) =>
  render(
    <IntlProvider {...intl}>
      <Harness value={value} />
    </IntlProvider>,
  );

describe('Feature: Send the shortlist to the client in Simple mode', () => {
  it('Scenario: The three steps, ticked by the Interview suggestion', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Send the shortlist to Falcon Pay' })).toBeTruthy();
    for (const name of ['Priya Nair', 'Daniel Novak', 'Hessa Al Mazrouei'])
      expect(screen.getByRole('checkbox', { name: new RegExp(name) })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: /Fatima Al Hammadi/ })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: /Fatima Al Hammadi/ }).closest('li')?.textContent).toContain(
      'Verify first',
    );
    // Lower-ranked people stay reachable.
    expect(screen.queryByRole('checkbox', { name: /Omar Haddad/ })).toBeNull();
    expect(screen.getByText('Hiring owner on this job')).toBeTruthy();
    expect(screen.getByText('Huda Client')).toBeTruthy();
    const days = within(screen.getByRole('radiogroup', { name: 'Ask for an answer by' })).getAllByRole('radio');
    expect(days.map((d) => d.closest('label')?.textContent)).toEqual(['Tue 8 Dec', 'Wed 9 Dec', 'Fri 11 Dec']);
    const sendAs = within(screen.getByRole('radiogroup', { name: 'Send as' })).getAllByRole('radio');
    expect(sendAs.map((d) => d.closest('label')?.textContent)).toEqual(['Secure link']);
    // The only address on the page is the recipient's: no candidate contact detail.
    expect(document.body.textContent?.match(/@example\.com/g)).toHaveLength(1);
  });

  it('"Show everyone" lists the rest, unticked', async () => {
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Show everyone (5)' }));
    expect(screen.getByRole('checkbox', { name: /Omar Haddad/ })).toHaveProperty('checked', false);
  });

  it('Scenario: Nothing is shared until she sends: the preview shows the three and the note, and calls nothing', async () => {
    fake.send.mockResolvedValue({ status: 'sent' });
    show();
    const note = 'Hi Huda, here are the 3 strongest of 21 for the QA role. One click on each tells me who to book.';
    await userEvent.type(screen.getByRole('textbox', { name: 'Your note to the client' }), note);
    await userEvent.click(screen.getByRole('button', { name: 'Preview as Huda Client' }));
    const dialog = screen.getByRole('dialog', { name: 'Preview as Huda Client' });
    expect(dialog.textContent).toContain(note);
    for (const text of ['Priya Nair', '82%', '72% verified', 'Daniel Novak', 'Hessa Al Mazrouei'])
      expect(dialog.textContent).toContain(text);
    expect(dialog.textContent).not.toContain('Fatima');
    expect(fake.send).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Send to Huda Client' }));
    expect(fake.send).toHaveBeenCalledExactlyOnceWith({
      jobId: id(9),
      candidateIds: [id(1), id(2), id(3)],
      recipients: [{ name: 'Huda Client', email: 'huda@example.com' }],
      answerBy: '2026-12-08',
      remind: true,
      note,
    });
    expect(fake.refresh).toHaveBeenCalled();
  });

  it('Scenario Outline: no candidate in the Interview bucket: nobody is ticked and Send stays disabled', async () => {
    show(page({ rows: ROWS.slice(3) }));
    const send = screen.getByRole('button', { name: 'Send to Huda Client' });
    expect(send).toHaveProperty('disabled', true);
    expect(screen.getByText('Tick at least one person to send the shortlist.')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: /Fatima Al Hammadi/ }));
    expect(send).toHaveProperty('disabled', false);
  });

  it('Scenario Outline: the job has no client contact: step 2 asks for a name and email', async () => {
    show(page({ recipient: null }));
    expect(screen.getByText('This job has no client contact yet. Enter who should get the shortlist.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Send to the client' }));
    expect(fake.send).not.toHaveBeenCalled();
    expect(screen.getByText('Enter their name.')).toBeTruthy();
  });

  it('Scenario Outline: the send fails: nothing was sent, and "Try again" sends again', async () => {
    fake.send.mockResolvedValue({ status: 'error', error: 'failed' });
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Send to Huda Client' }));
    expect(screen.getByRole('alert').textContent).toContain('That did not go through. Nothing was sent.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(fake.send).toHaveBeenCalledTimes(2);
  });

  it('Scenario: Undo send within 30 seconds, then "Revoke link"', async () => {
    const sharedAt = new Date();
    const sent = {
      packId: id(20),
      client: 'Huda Client',
      sharedAt,
      today: true,
      undoUntil: new Date(sharedAt.getTime() + 30_000),
      openedAt: null,
      decided: 0,
      of: 3,
      interviews: 0,
      links: [{ shareId: id(21), client: 'Huda Client' }],
    };
    fake.undo.mockResolvedValue('undone');
    show(page({ sent }));
    expect(
      screen.getByRole('heading', { name: 'Sent. We will tell you the moment Huda Client answers.' }),
    ).toBeTruthy();
    const steps = screen.getByRole('list', { name: 'Progress' }).textContent;
    for (const text of ['Sent', 'Opened', 'Not yet', 'Decided', '0 of 3', 'Interviews booked', '0'])
      expect(steps).toContain(text);
    expect(screen.queryByRole('button', { name: /Revoke link/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Undo send' }));
    expect(fake.undo).toHaveBeenCalledExactlyOnceWith({ jobId: id(9), packId: id(20) });
    expect(screen.getByText('Taken back. The links no longer open and no email was sent.')).toBeTruthy();
  });

  it('past the window, "Revoke link" replaces "Undo send"', () => {
    const sharedAt = new Date(Date.now() - 60_000);
    show(
      page({
        sent: {
          packId: id(20),
          client: 'Huda Client',
          sharedAt,
          today: true,
          undoUntil: null,
          openedAt: null,
          decided: 0,
          of: 3,
          interviews: 0,
          links: [{ shareId: id(21), client: 'Huda Client' }],
        },
      }),
    );
    expect(screen.queryByRole('button', { name: 'Undo send' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Revoke link for Huda Client' })).toBeTruthy();
  });
});
