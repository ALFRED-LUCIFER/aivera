// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import JobError from './error.tsx';

afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

// AIV-P1-100 "Loading and error": a failed header read shows the message and a retry, and no counts.
describe('JobError', () => {
  it('says the job could not load, retries on the button, and shows no counts', () => {
    const retry = vi.fn();
    render(
      <IntlProvider {...intl}>
        <JobError error={new Error('x')} retry={retry} />
      </IntlProvider>,
    );
    expect(screen.getByRole('alert').textContent).toBe('We could not load this job. Try again.Try again');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.queryByRole('navigation', { name: 'Stages of this job' })).toBeNull();
  });
});
