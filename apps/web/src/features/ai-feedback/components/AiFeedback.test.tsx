// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeedbackView } from '../domain/feedback.ts';
import { AiFeedback } from './AiFeedback.tsx';

// AIV-P1-126: the feedback controls in their states.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const view = (over: Partial<FeedbackView> = {}): FeedbackView => ({
  kind: 'suggested_question',
  asking: null,
  reason: '',
  pending: false,
  recorded: false,
  failed: false,
  onHelpful: vi.fn(),
  onAsk: vi.fn(),
  onReasonChange: vi.fn(),
  onSend: vi.fn(),
  ...over,
});

const draw = (v: FeedbackView) =>
  render(
    <IntlProvider {...intl}>
      <AiFeedback view={v} />
    </IntlProvider>,
  );

describe('AiFeedback', () => {
  it('names its output and words every button, with no reason list until one is asked', async () => {
    const v = view();
    draw(v);
    const group = screen.getByRole('group', { name: 'Feedback on this question' });
    expect(group).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Helpful' }));
    await userEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
    await userEvent.click(screen.getByRole('button', { name: 'Correct…' }));
    expect(v.onHelpful).toHaveBeenCalled();
    expect(v.onAsk).toHaveBeenNthCalledWith(1, 'not_helpful');
    expect(v.onAsk).toHaveBeenNthCalledWith(2, 'corrected');
    expect(screen.queryByLabelText('Reason')).toBeNull();
  });

  it('asks for a reason from the codes, focused, and sends it with Record', async () => {
    const v = view({ asking: 'not_helpful', reason: 'not_relevant_to_job' });
    draw(v);
    const reason = screen.getByLabelText('Reason');
    expect(document.activeElement).toBe(reason);
    expect(screen.getByRole('button', { name: 'Not helpful' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain('Not relevant to the job');
    await userEvent.selectOptions(reason, 'unclear');
    expect(v.onReasonChange).toHaveBeenCalledWith('unclear');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(v.onSend).toHaveBeenCalled();
  });

  it('thanks the member once recorded, and says so when it failed', () => {
    draw(view({ recorded: true }));
    expect(screen.getByRole('status').textContent).toBe(
      'Thanks. This is recorded for this workspace and changes no score.',
    );
    cleanup();
    draw(view({ failed: true }));
    expect(screen.getByRole('alert').textContent).toBe('This could not be recorded. Try again.');
  });
});
