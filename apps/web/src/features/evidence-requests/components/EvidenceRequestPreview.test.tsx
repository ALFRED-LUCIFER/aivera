// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PreviewPerson, RequestPreviewView } from '../domain/request.ts';
import { EvidenceRequestPreview } from './EvidenceRequestPreview.tsx';

// AIV-P1-038: the evidence request preview, for one person and for several. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const person = (name: string, message: string, over: Partial<PreviewPerson> = {}): PreviewPerson => ({
  requestId: `r-${name}`,
  name,
  message,
  drafted: true,
  competencies: 2,
  ...over,
});
const view = (people: PreviewPerson[], over: Partial<RequestPreviewView> = {}): RequestPreviewView => ({
  status: 'ready',
  people,
  saved: null,
  opened: 1,
  onMessageChange: vi.fn(),
  onMessageBlur: vi.fn(),
  onCancel: vi.fn(),
  ...over,
});
const show = (v: RequestPreviewView) =>
  render(
    <IntlProvider {...intl}>
      <EvidenceRequestPreview view={v} />
    </IntlProvider>,
  );

describe('Feature: Drafted evidence request shown as a preview', () => {
  it("Scenario: Sara's preview: not sent yet, her drafted message editable, and Send off", async () => {
    const v = view([person('Sara Al Qahtani', 'Hi Sara,')]);
    show(v);
    const card = screen.getByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });
    expect(within(card).getByText('Not sent yet')).toBeTruthy();
    const field = within(card).getByRole('textbox', { name: 'Message, drafted by Credalent' });
    expect(document.activeElement).toBe(field);
    expect(card.textContent).toContain(
      'Covers the 2 competencies that rest on claims. The candidate sees only this message.',
    );
    expect(card.textContent).toContain('Reminders after 2 days, at most twice. Replies go to you.');
    // SAFETY: Send is AIV-P1-039: nothing here can send.
    expect((within(card).getByRole('button', { name: 'Send request' }) as HTMLButtonElement).disabled).toBe(true);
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
    const card = screen.getByRole('region', { name: 'Preview: evidence request to 2 people' });
    expect(card.textContent).toContain(
      'Youssef Aziz and Paolo Garcia each get a message naming only their own open claims, with a link to a two-minute upload page.',
    );
    expect(within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Youssef Aziz' }).value).toContain(
      'route optimiser',
    );
    expect(within(card).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to Paolo Garcia' }).value).toContain(
      'event sourcing',
    );
    expect(within(card).getByRole('button', { name: 'Send 2 requests' })).toBeTruthy();
  });

  it('Scenario: Model unavailable: the template is labelled as such, editable, still a preview', () => {
    show(view([person('Sara Al Qahtani', 'Hello,', { drafted: false })]));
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
    expect(screen.getByRole('status').textContent).toBe(text);
    expect(screen.queryByRole('region')).toBeNull();
  });
});
