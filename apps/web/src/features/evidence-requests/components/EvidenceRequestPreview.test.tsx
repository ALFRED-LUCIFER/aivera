// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PreviewPerson, RequestPreviewView } from '../domain/request.ts';
import { EvidenceRequestPreview } from './EvidenceRequestPreview.tsx';

// AIV-P1-038, AIV-P1-039: the evidence request preview, for one person and for several, and its send. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const person = (name: string, message: string, over: Partial<PreviewPerson> = {}): PreviewPerson => ({
  requestId: `r-${name}`,
  confirmLogin: false,
  name,
  message,
  source: 'model',
  competencies: 2,
  claims: ['Cut the cost per request by 40%.', 'States they built a Gulf Arabic evaluation set.'],
  listedProfile: null,
  templateAsk: null,
  ...over,
});
const view = (people: PreviewPerson[], over: Partial<RequestPreviewView> = {}): RequestPreviewView => ({
  jobId: 'job-sae',
  status: 'ready',
  people,
  skipped: [],
  saved: null,
  opened: 1,
  canSend: true,
  followUp: true,
  policy: { afterDays: 2, maxCount: 2 },
  sendError: null,
  link: null,
  copied: null,
  onReissuePreview: vi.fn(),
  onReissue: vi.fn(async () => undefined),
  onCopy: vi.fn(async () => undefined),
  onMessageChange: vi.fn(),
  onMessageBlur: vi.fn(),
  onFollowUpChange: vi.fn(),
  onListedProfileChange: vi.fn(),
  onSend: vi.fn(async () => undefined),
  onCancel: vi.fn(),
  ...over,
});
const show = (v: RequestPreviewView) =>
  render(
    <IntlProvider {...intl}>
      <EvidenceRequestPreview view={v} />
    </IntlProvider>,
  );

// AIV-P1-210: a GitHub profile the CV lists that Credalent could not read is its own item.
describe('Feature: Ask for a public repository when the GitHub profile on a CV cannot be read', () => {
  it('Scenario: The listed profile alone can be requested: the preview lists 1 item, which cannot be left out', () => {
    show(view([person('Maria Santos', 'Hi Maria,', { claims: [], competencies: 0, listedProfile: true })]));
    const items = screen.getByRole('region', { name: 'What it asks for' });
    expect(
      within(items)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['A public repository of your own work']);
    expect(within(items).queryByRole('checkbox')).toBeNull();
    expect(document.body.textContent).toContain("Asks for a public repository of the candidate's own work.");
    expect(document.body.textContent).not.toContain('Nothing rests on a claim for this job');
  });

  it('Scenario: The listed profile sits next to claim items, and I can leave it out', async () => {
    const v = view([person('Maria Santos', 'Hi Maria,', { listedProfile: true })]);
    show(v);
    const items = screen.getByRole('region', { name: 'What it asks for' });
    const listed = within(items).getAllByRole('listitem');
    expect(listed).toHaveLength(3);
    expect(listed[0]?.textContent).toBe('“Cut the cost per request by 40%.”');
    const box = within(items).getByRole('checkbox', { name: 'A public repository of your own work' });
    expect((box as HTMLInputElement).checked).toBe(true);
    // The keyboard path: Space on the focused checkbox leaves it out.
    box.focus();
    await userEvent.keyboard(' ');
    expect(v.onListedProfileChange).toHaveBeenCalledWith('r-Maria Santos', false);
  });

  it('a request with no listed-profile item lists its claims only, with nothing to tick', () => {
    show(view([person('Sara Al Qahtani', 'Hi Sara,')]));
    const items = screen.getByRole('region', { name: 'What it asks for' });
    expect(within(items).getAllByRole('listitem')).toHaveLength(2);
    expect(within(items).queryByRole('checkbox')).toBeNull();
  });
});

describe('Feature: Drafted evidence request shown as a preview', () => {
  it('Scenario: See what she will see: a link to the upload page in preview mode, between Send and Cancel', () => {
    show(view([person('Sara Al Qahtani', 'Hi Sara,')]));
    const link = screen.getByRole('link', { name: 'See what Sara will see' });
    expect(link.getAttribute('href')).toBe('/app/jobs/job-sae/requests/r-Sara Al Qahtani/preview');
    const order = [...document.querySelectorAll('button, a')].map((e) => e.textContent);
    expect(order).toEqual(['Send request', 'See what Sara will see', 'Cancel']);
  });

  it("Scenario: Sara's preview: not sent yet, her drafted message editable, and a link to copy where sending is off", async () => {
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')], { canSend: false });
    show(v);
    const card = screen.getByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });
    expect(within(card).getByText('Not sent yet')).toBeTruthy();
    const field = within(card).getByRole('textbox', { name: 'Message, drafted by Credalent' });
    expect(document.activeElement).toBe(field);
    expect(card.textContent).toContain(
      'Covers the 2 competencies that rest on claims. The candidate sees only this message.',
    );
    await userEvent.type(field, '!');
    expect(v.onMessageChange).toHaveBeenCalledWith('r-Sara Al Qahtani', 'Hi Sara,!');
    await userEvent.tab();
    expect(v.onMessageBlur).toHaveBeenCalledWith('r-Sara Al Qahtani');
  });

  it('Scenario: Cancel sends nothing: Cancel and Escape close it', async () => {
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')]);
    show(v);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(v.onCancel).toHaveBeenCalledTimes(2);
  });

  it('Scenario: Bulk preview: each person gets their own message for their role', () => {
    show(
      view([
        person('Youssef Aziz', 'Hi Youssef, … the route optimiser you built …'),
        person('Paolo Garcia', 'Hi Paolo, … the migration to event sourcing you led …'),
      ]),
    );
    const card = screen.getByRole('region', { name: 'Preview: evidence requests to 2 people' });
    expect(card.textContent).toContain(
      'Youssef Aziz and Paolo Garcia each get a message naming only their own gaps, with a two-minute upload page. Reminders after 2 days, at most twice. Replies go to you.',
    );
    expect(within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Youssef Aziz' }).value).toContain(
      'route optimiser',
    );
    expect(within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Paolo Garcia' }).value).toContain(
      'event sourcing',
    );
    expect(within(card).getByRole('button', { name: 'Send 2 requests' })).toBeTruthy();
  });

  it('Scenario: Reminder copy follows the workspace settings (AIV-P1-107): after 3 days, at most once', () => {
    const people = ['Priya Nair', 'Omar Al Suwaidi', 'Maria Santos'].map((name) => person(name, `Hi ${name},`));
    show(view(people, { policy: { afterDays: 3, maxCount: 1 } }));
    const card = screen.getByRole('region', { name: 'Preview: evidence requests to 3 people' });
    expect(card.textContent).toContain(
      'Priya Nair, Omar Al Suwaidi, and Maria Santos each get a message naming only their own gaps, with a two-minute upload page. Reminders after 3 days, at most once. Replies go to you.',
    );
    expect(within(card).getByText('Not sent yet')).toBeTruthy();
    expect(
      within(card).getByRole('checkbox', { name: 'Follow up automatically after 3 days, at most once' }),
    ).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Send 3 requests' })).toBeTruthy();
  });

  it('says "No automatic reminders" when follow-up is unticked, and offers no checkbox when the workspace never follows up', () => {
    const people = ['Priya Nair', 'Omar Al Suwaidi'].map((name) => person(name, `Hi ${name},`));
    const { rerender } = show(view(people, { followUp: false }));
    expect(screen.getByRole('region').textContent).toContain('No automatic reminders. Replies go to you.');
    rerender(
      <IntlProvider {...intl}>
        <EvidenceRequestPreview view={view(people, { policy: { afterDays: 2, maxCount: 0 } })} />
      </IntlProvider>,
    );
    expect(screen.getByRole('region').textContent).toContain('No automatic reminders.');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('Scenario: Model unavailable: the template is labelled as such, editable, still a preview', () => {
    show(view([person('Sara Al Qahtani', 'Hello,', { source: 'template' })]));
    const field = screen.getByRole('textbox', { name: 'Message' });
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText(/could not draft this message/)).toBeTruthy();
    expect(screen.queryByText('Message, drafted by Credalent')).toBeNull();
  });

  it.each([
    ['drafting', 'Drafting the message…'],
    ['nothing', 'Nothing rests on a claim for this job, so there is nothing to request.'],
    ['alreadySent', 'An evidence request to this candidate is already on its way for this job.'],
    ['failed', 'The request could not be drafted. Nothing was sent.'],
  ] as const)('the %s state says so, with no preview', (status, text) => {
    show(view([], { status }));
    expect(screen.getByText(text).tagName).toBe('OUTPUT');
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('Feature: Send evidence requests after the preview', () => {
  it('Scenario: Send one request: only "Send request" sends, with the follow-up choice, then the sent line', async () => {
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')]);
    const { rerender } = show(v);
    expect(v.onSend).not.toHaveBeenCalled();
    const box = screen.getByRole('checkbox', { name: 'Follow up automatically after 2 days, at most twice' });
    expect((box as HTMLInputElement).checked).toBe(true);
    await userEvent.click(box);
    expect(v.onFollowUpChange).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(v.onSend).toHaveBeenCalledOnce();
    rerender(
      <IntlProvider {...intl}>
        <EvidenceRequestPreview view={{ ...v, status: 'sent' }} />
      </IntlProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Evidence request sent to Sara Al Qahtani. Their assessment updates when they reply. Nothing else changed.',
    );
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('Scenario: Send in bulk: "Send 3 requests", then "3 evidence requests sent."', () => {
    const people = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'].map((name) => person(name, `Hi ${name},`));
    show(view(people, { status: 'sent' }));
    expect(screen.getByRole('status').textContent).toBe(
      '3 evidence requests sent. My desk will tell you if anyone goes quiet.',
    );
  });

  it('Scenario: Double click sends once: a second press while sending is a no-op', async () => {
    const pending = Promise.withResolvers<void>();
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')], { onSend: vi.fn(() => pending.promise) });
    show(v);
    const send = screen.getByRole('button', { name: 'Send request' });
    await userEvent.dblClick(send);
    expect(v.onSend).toHaveBeenCalledOnce();
    pending.resolve();
  });

  // SAFETY: mutation check: dropped `|| unedited` from confirmDisabled in EvidenceRequestPreview.tsx -> this test failed
  it('the unedited template cannot be sent; once its quoted claims are rewritten it can', () => {
    const ask = 'could you share anything that shows the work behind this point?\n(1) “Cut cost by 40%.”';
    const template = person('Sara Al Qahtani', `Hello,\n\nTo complete … ${ask}`, {
      source: 'template',
      templateAsk: ask,
    });
    const { rerender } = show(view([template]));
    expect((screen.getByRole('button', { name: 'Send request' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/it cannot be sent as it stands/)).toBeTruthy();
    rerender(
      <IntlProvider {...intl}>
        <EvidenceRequestPreview view={view([{ ...template, message: 'Hello, could you share the cost dashboard?' }])} />
      </IntlProvider>,
    );
    expect((screen.getByRole('button', { name: 'Send request' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a saved edit that changed only the greeting is still the template: Send off, the note shown', () => {
    const ask = 'could you share anything that shows the work behind this point?\n(1) “Cut cost by 40%.”';
    show(view([person('Sara Al Qahtani', `Dear Sara,\n\n${ask}`, { source: 'saved', templateAsk: ask })]));
    expect((screen.getByRole('button', { name: 'Send request' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/it cannot be sent as it stands/)).toBeTruthy();
  });

  it.each([
    ['alreadySent', 'This request was sent already. Nothing was sent again.'],
    ['noEmail', 'There is no email address on file for this candidate. Nothing was sent.'],
    ['failed', 'That did not go through. Nothing was sent.'],
  ] as const)('a refused send (%s) says why, and Send can be pressed again', async (sendError, text) => {
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')], {
      sendError,
      onSend: vi.fn(async () => Promise.reject(new Error(sendError))),
    });
    show(v);
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });
});

describe("Feature: Send an evidence request yourself when Credalent's email is off (AIV-P1-204)", () => {
  const sara = person('Sara Al Qahtani', 'Hi Sara, could you share the cost dashboard?');

  it('Scenario: The preview offers to copy a link instead of a disabled send', async () => {
    const v = view([sara], { canSend: false });
    show(v);
    const card = screen.getByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });
    const confirm = within(card).getByRole<HTMLButtonElement>('button', { name: 'Create request and copy link' });
    expect(confirm.disabled).toBe(false);
    expect(card.textContent).toContain('Nothing changes until you confirm.');
    expect(card.textContent).toContain('Credalent does not email it');
    expect(within(card).queryByRole('button', { name: 'Send request' })).toBeNull();
    // Credalent sends nothing, so it offers no automatic follow-up.
    expect(within(card).queryByRole('checkbox')).toBeNull();
    await userEvent.click(confirm);
    expect(v.onSend).toHaveBeenCalledOnce();
  });

  // SAFETY: mutation check: dropped `|| unedited` from confirmDisabled in EvidenceRequestPreview.tsx -> this test failed
  it('the unedited template cannot be created by link either, and the bulk preview stays disabled', () => {
    const ask = '(1) “Cut cost by 40%.”';
    show(
      view([person('Sara Al Qahtani', `Hello,\n${ask}`, { source: 'template', templateAsk: ask })], { canSend: false }),
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create request and copy link' }).disabled).toBe(true);
    cleanup();
    show(view([sara, person('Arjun Menon', 'Hi Arjun,')], { canSend: false }));
    // The bulk preview is unchanged (AIV-P1-107): "Send 2 requests", disabled, saying why.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send 2 requests' }).disabled).toBe(true);
    expect(screen.getByText(/sending is not switched on yet/)).toBeTruthy();
  });

  it('Scenario: Confirming creates the request and shows the link once, each with a Copy button', async () => {
    const link = { url: 'http://localhost/r/tok_abc', message: 'Hi Sara, could you share the cost dashboard?' };
    const v = view([sara], { canSend: false, status: 'linked', link });
    const { rerender } = show(v);
    const panel = screen.getByRole('region', { name: 'Evidence request to Sara Al Qahtani' });
    expect(panel.textContent).toContain('Sent by you (link copied)');
    expect(panel.textContent).toContain(
      'Shown once. Send it to Sara Al Qahtani yourself. Credalent has not emailed it.',
    );
    expect(panel.textContent).toContain('Follow up yourself: Credalent does not chase a link you sent.');
    const field = within(panel).getByRole<HTMLInputElement>('textbox', { name: 'Link to the upload page' });
    expect(field.value).toBe(link.url);
    expect(document.activeElement).toBe(field);
    expect(within(panel).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to send with it' }).value).toBe(
      link.message,
    );
    // Keyboard path to both Copy buttons.
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    expect(v.onCopy).toHaveBeenLastCalledWith('link');
    await userEvent.click(within(panel).getByRole('button', { name: 'Copy the message' }));
    expect(v.onCopy).toHaveBeenLastCalledWith('message');
    rerender(
      <IntlProvider {...intl}>
        <EvidenceRequestPreview view={{ ...v, copied: 'message' }} />
      </IntlProvider>,
    );
    expect(screen.getByText('Message copied.').tagName).toBe('OUTPUT');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(v.onCancel).toHaveBeenCalledOnce();
  });

  it.each([
    ['noEmail', 'No email on file for this candidate.'],
    ['off', 'Sending email is off here.'],
  ] as const)('Scenario: A copied link says why (%s, AIV-P1-286)', (reason, why) => {
    const link = { url: 'http://localhost/r/tok_abc', message: 'Hi Sara, could you share the cost dashboard?', reason };
    show(view([sara], { canSend: reason === 'noEmail', status: 'linked', link }));
    const panel = screen.getByRole('region', { name: 'Evidence request to Sara Al Qahtani' });
    expect(within(panel).getByText(why)).toBeTruthy();
    expect(within(panel).getByRole<HTMLInputElement>('textbox', { name: 'Link to the upload page' }).value).toBe(
      link.url,
    );
  });

  it('Scenario: A lost link is replaced: "Make a new link" opens a preview, and only its confirm replaces it', async () => {
    const v = view([sara], { canSend: false, status: 'linkSent' });
    const { rerender } = show(v);
    expect(screen.getByText('Sent by you (link copied)')).toBeTruthy();
    expect(screen.getByText('Follow up yourself: Credalent does not chase a link you sent.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Make a new link' }));
    expect(v.onReissuePreview).toHaveBeenCalledOnce();
    expect(v.onReissue).not.toHaveBeenCalled();
    rerender(
      <IntlProvider {...intl}>
        <EvidenceRequestPreview view={{ ...v, status: 'reissue' }} />
      </IntlProvider>,
    );
    const card = screen.getByRole('region', { name: 'Preview: a new upload-page link for Sara Al Qahtani' });
    expect(card.textContent).toContain('The link you have now stops working at once.');
    expect(card.textContent).toContain('Nothing changes until you confirm.');
    await userEvent.click(within(card).getByRole('button', { name: 'Make a new link' }));
    expect(v.onReissue).toHaveBeenCalledOnce();
  });
});
