// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ResendView, YouItem } from '../domain/desk.ts';
import { ActionCards } from './ActionCards.tsx';

// AIV-P1-266: My desk's action cards, with the items AIV-P2-017 kept (AIV-P1-084's rubrics to approve, AIV-P1-170's
// requests not delivered). Synthetic job titles and names.

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
const show = (items: YouItem[], extra: Partial<Parameters<typeof ActionCards>[0]> = {}) =>
  render(
    <IntlProvider {...intl}>
      <ActionCards items={items} clients={[]} answered={[]} {...extra} />
    </IntlProvider>,
  );

const since = new Date('2026-11-15T06:00:00Z');
const ITEMS: YouItem[] = [
  {
    kind: 'interview',
    key: 'i',
    jobId: 'qa',
    job: 'QA Automation Engineer',
    applicationIds: ['a-priya', 'a-daniel', 'a-hessa'],
    since,
    age: 0,
  },
  { kind: 'proof', key: 'e', jobId: 'qa', job: 'QA Automation Engineer', count: 2, since, age: 2 },
  {
    kind: 'pack',
    key: 'p',
    jobId: 'qa',
    packId: 'p1',
    job: 'QA Automation Engineer',
    client: 'Falcon Pay',
    since,
    age: 1,
  },
  { kind: 'rubric', key: 'r', jobId: 'j5', job: 'Senior Product Designer', version: 1, returned: false, since, age: 3 },
  {
    kind: 'scorecard',
    key: 's',
    interviewId: 'i1',
    job: 'Senior AI Engineer',
    candidate: 'Daniel Novak',
    round: 1,
    scheduledAt: '2026-11-18T10:00:00.000Z',
    today: true,
    since,
    age: 0,
  },
  { kind: 'triage', key: 't', job: '', count: 212, since, age: 0 },
];

describe('Scenario: The things that need her, one card each', () => {
  it('"3 ready to interview", "2 waiting on proof", "1 shortlist to send", then the kept items, each with one action', () => {
    show(ITEMS, {
      clients: [{ shareId: 's1', job: 'Senior AI Engineer', client: 'Dune Logistics', href: '/app/jobs/j1/packs/p9' }],
      answered: [{ requestId: 'q1', candidate: 'Sara Al Qahtani', job: 'Senior AI Engineer', href: '/x', refused: 1 }],
    });
    const cards = screen.getAllByRole('listitem');
    expect(cards.map((r) => r.textContent)).toEqual([
      '3ready to interviewQA Automation EngineerInvite all 3',
      '2waiting on proofRequested 2 days agoSend a reminder',
      '1shortlist to sendFalcon Pay is waitingSend shortlist',
      'Approve the scoring guideSenior Product Designer. Assessment cannot start.Open',
      'Round 1 scorecard: Daniel NovakSenior AI Engineer. Interview today at 14:00.Open',
      '212Triage new applications212 new applications across your jobs.Open inbox',
      'Client decisions received: Senior AI EngineerFrom Dune LogisticsOpen',
      'Sara Al Qahtani answered your evidence requestSenior AI Engineer1 file was rejected by the malware scanOpen',
    ]);
    // "Invite all 3" opens the ranking's choose preview for those three: it changes nothing by itself.
    expect(screen.getByRole('link', { name: 'Invite all 3: QA Automation Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/qa/candidates?invite=a-priya,a-daniel,a-hessa',
    );
    expect(screen.getByRole('link', { name: 'Send a reminder: QA Automation Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/qa/evidence',
    );
    expect(screen.getByRole('link', { name: 'Send shortlist: QA Automation Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/qa/packs/p1',
    );
    expect(
      screen.getByRole('link', { name: 'Open the Senior Product Designer scoring guide' }).getAttribute('href'),
    ).toBe('/app/jobs/j5/rubric');
    expect(
      screen.getByRole('link', { name: 'Open the round 1 scorecard for Senior AI Engineer' }).getAttribute('href'),
    ).toBe('/app/interviews/i1');
    expect(screen.getByRole('link', { name: 'Open inbox' }).getAttribute('href')).toBe('/app/inbox');
    expect(screen.getByRole('link', { name: 'Open pack: Senior AI Engineer' }).getAttribute('href')).toBe(
      '/app/jobs/j1/packs/p9',
    );
    expect(screen.getByRole('link', { name: 'Open Sara Al Qahtani’s evidence' }).getAttribute('href')).toBe('/x');
  });

  it("a shortlist for the team's own job names the job; a request sent today says so", () => {
    show([
      { ...(ITEMS[2] as YouItem & { kind: 'pack' }), client: null },
      { ...(ITEMS[1] as YouItem & { kind: 'proof' }), age: 0 },
    ]);
    expect(screen.getAllByRole('listitem').map((r) => r.textContent)).toEqual([
      '1shortlist to sendQA Automation EngineerSend shortlist',
      '2waiting on proofRequested todaySend a reminder',
    ]);
  });

  it('a returned version says so in words, not colour alone; an unnamed applicant is "an applicant"', () => {
    show([
      { ...ITEMS[3], returned: true } as YouItem,
      { ...(ITEMS[4] as YouItem & { kind: 'scorecard' }), candidate: null, today: false, scheduledAt: null },
    ]);
    expect(screen.getByText('Returned with a note')).toBeTruthy();
    expect(screen.getByText('Round 1 scorecard: an applicant')).toBeTruthy();
    expect(screen.getByText('Senior AI Engineer. Not scheduled yet.')).toBeTruthy();
  });
});

describe('Scenario: Nothing needs her today', () => {
  it('renders no card', () => {
    show([]);
    expect(screen.queryByRole('listitem')).toBeNull();
  });
});

const view = (over: Partial<ResendView> = {}): ResendView => ({
  opened: null,
  done: null,
  sent: [],
  onOpen: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(async () => undefined),
  ...over,
});
const showWith = (items: YouItem[], resend: ResendView) =>
  render(
    <IntlProvider {...intl}>
      <ActionCards items={items} clients={[]} answered={[]} resend={resend} />
    </IntlProvider>,
  );

describe('An evidence request not delivered (AIV-P1-170)', () => {
  const sara: YouItem & { kind: 'undelivered' } = {
    kind: 'undelivered',
    key: 'u',
    requestId: 'r1',
    job: 'Senior AI Engineer',
    candidate: 'Sara Al Qahtani',
    failure: 'bounced',
    message: 'Hi Sara,\n\nCould you share the evaluation set?',
    since,
    age: 1,
  };
  it('its card says why, and has one "Send again" button that only opens the preview', () => {
    const resend = view();
    showWith([sara, { ...sara, key: 'a', requestId: 'r2', candidate: null, failure: 'failed', age: 0 }], resend);
    expect(screen.getAllByRole('listitem').map((r) => r.textContent)).toEqual([
      'Evidence request not delivered: Sara Al QahtaniSenior AI Engineer. The email bounced.Send again',
      'Evidence request not delivered: an applicantSenior AI Engineer. The email could not be delivered.Send again',
    ]);
    const [first] = screen.getAllByRole('button', { name: 'Send again: evidence request for Senior AI Engineer' });
    fireEvent.click(first as HTMLElement);
    expect(resend.onOpen).toHaveBeenCalledWith(sara);
    expect(resend.onConfirm).not.toHaveBeenCalled();
  });

  it('the preview shows the message as sent and "Nothing is sent until you confirm."; only its Send again sends', () => {
    const resend = view({ opened: sara });
    showWith([sara], resend);
    const preview = screen.getByRole('region', { name: 'Send the evidence request to Sara Al Qahtani again' });
    expect(preview.textContent).toContain('For Senior AI Engineer');
    expect(preview.textContent).toContain('Could you share the evaluation set?');
    expect(preview.textContent).toContain('Nothing is sent until you confirm.');
    fireEvent.click(within(preview).getByRole('button', { name: 'Send again' }));
    expect(resend.onConfirm).toHaveBeenCalledOnce();
  });

  it('a request sent again leaves the list, and the success line names who it went to', () => {
    showWith([sara], view({ sent: ['r1'], done: { candidate: 'Sara Al Qahtani' } }));
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(
      'Evidence request sent to Sara Al Qahtani again. Nothing else changed.',
    );
  });
});
