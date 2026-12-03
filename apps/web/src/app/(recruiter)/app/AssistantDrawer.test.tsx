// @vitest-environment jsdom
import type { Answer, ContextLine } from '@credalent/assistant';
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAssistantController } from '@/features/assistant/hooks/useAssistantController.ts';
import { AssistantPanel } from '@/features/assistant/components/AssistantPanel.tsx';

// Feature: Ask Credalent on every recruiter page (AIV-P2-029) and its previews (AIV-P2-030). Synthetic cast only.

let pathname = '/app';
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ refresh }) }));
vi.mock('@/features/assistant/services/assistant.ts', () => ({}));

const JOB = '0190d4a2-0000-7000-8000-0000000000a1';
const SARA = '0190d4a2-0000-7000-8000-0000000000c1';
const services = {
  describeAssistantContext: vi.fn(async (_c: unknown): Promise<ContextLine | null> => null),
  askAssistant: vi.fn(async (_i: unknown): Promise<Answer> => ({ status: 'unavailable' })),
  confirmAssistantAction: vi.fn(async (_id: unknown) => ({ status: 'applied' }) as const),
};

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});
beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Harness() {
  return <AssistantPanel view={useAssistantController(services)} />;
}
const open = async () => {
  render(
    <IntlProvider {...intl}>
      <Harness />
    </IntlProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Ask Credalent' }));
  return screen.getByRole('dialog', { name: 'Credalent assistant' });
};
const line = (page: ContextLine['page'], parts: Partial<ContextLine> = {}): ContextLine => ({
  page,
  title: null,
  subtitle: null,
  count: null,
  number: null,
  ...parts,
});

describe('Scenario Outline: Each page has its own context and suggestions', () => {
  it.each([
    [
      '/app',
      line('desk', { count: 5 }),
      'Context: My desk, 5 jobs',
      'What should I do first to close a job this week?',
    ],
    [
      '/app/inbox',
      line('inbox', { count: 181 }),
      'Context: Inbox, 181 people',
      'Which job has the most new applications?',
    ],
    [
      '/app/jobs',
      line('jobs', { count: 5 }),
      'Context: Jobs, 5 active',
      'Which job is furthest from a decision, and why?',
    ],
    [
      `/app/jobs/${JOB}/candidates`,
      line('candidates', { title: 'Senior AI Engineer', count: 64 }),
      'Context: Senior AI Engineer, 64 candidates',
      'Why is the first candidate ranked above the second?',
    ],
    [
      `/app/candidates/${SARA}`,
      line('candidate', { title: 'Sara Al Qahtani', subtitle: 'Senior AI Engineer' }),
      'Context: Sara Al Qahtani, Senior AI Engineer',
      "Explain this candidate's ranking with citations",
    ],
    ['/app/pool', line('pool'), 'Context: Talent pool', 'Which job is furthest from a decision, and why?'],
    [
      '/app/value',
      line('value', { count: 5 }),
      'Context: Overview, 5 jobs',
      'What should I do first to close a job this week?',
    ],
  ])('%s', async (path, context, shown, first) => {
    pathname = path;
    services.describeAssistantContext.mockResolvedValueOnce(context);
    const drawer = await open();
    expect(await within(drawer).findByText(shown)).toBeTruthy();
    const suggested = within(drawer).getByRole('heading', { name: 'Suggested from this page' }).parentElement;
    expect(within(suggested as HTMLElement).getAllByRole('button')[0]?.textContent).toBe(first);
  });
});

describe('Scenario: Asking a suggested question', () => {
  it('shows "Thinking…" to screen readers, then the answer with each citation a link to its evidence', async () => {
    pathname = `/app/jobs/${JOB}/candidates`;
    const reply = Promise.withResolvers<Answer>();
    services.askAssistant.mockImplementationOnce(() => reply.promise);
    const drawer = await open();
    await userEvent.click(
      within(drawer).getByRole('button', { name: 'Why is the first candidate ranked above the second?' }),
    );
    const thinking = within(drawer).getByText('Thinking…');
    expect(thinking.closest('[aria-live="polite"]')).toBeTruthy();
    expect(services.askAssistant).toHaveBeenCalledWith({
      context: { page: 'candidates', jobId: JOB },
      question: 'Why is the first candidate ranked above the second?',
    });
    reply.resolve({
      status: 'answered',
      refused: null,
      previews: [],
      skipped: [],
      statements: [
        {
          text: 'Sara Al Qahtani authored 412 of 460 commits in the eval harness.',
          claim: false,
          citations: [
            {
              sourceId: 'ev-1',
              label: 'Sara Al Qahtani · llm-eval-harness',
              href: `/app/candidates/${SARA}?job=${JOB}#evidence`,
            },
          ],
        },
      ],
    });
    const link = await within(drawer).findByRole('link', { name: 'Sara Al Qahtani · llm-eval-harness' });
    expect(link.getAttribute('href')).toBe(`/app/candidates/${SARA}?job=${JOB}#evidence`);
    expect(within(drawer).queryByText('Thinking…')).toBeNull();
  });
});

describe('Scenario: The promise is always visible', () => {
  it('the drawer footer reads the promise', async () => {
    const drawer = await open();
    expect(
      within(drawer).getByText(
        'Answers cite the evidence they use. Any change is shown as a preview and waits for your confirmation.',
      ),
    ).toBeTruthy();
  });
});

describe('a question over 500 characters', () => {
  it('is refused in the drawer and never sent', async () => {
    const drawer = await open();
    await userEvent.click(within(drawer).getByLabelText('Ask about what is on this page'));
    await userEvent.paste('x'.repeat(501));
    await userEvent.keyboard('{Enter}');
    expect(await within(drawer).findByText('Ask in 500 characters or fewer.')).toBeTruthy();
    expect(services.askAssistant).not.toHaveBeenCalled();
  });
});

describe('Scenario: Keyboard and focus', () => {
  it('opens on the question field; Escape closes it and focus returns to "Ask Credalent"', async () => {
    render(
      <IntlProvider {...intl}>
        <Harness />
      </IntlProvider>,
    );
    screen.getByRole('button', { name: 'Ask Credalent' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByLabelText('Ask about what is on this page'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask Credalent' }));
  });
});

describe('Scenario: Loading and failure', () => {
  it('says the assistant is unavailable, and could not answer with sources', async () => {
    const drawer = await open();
    await userEvent.type(within(drawer).getByLabelText('Ask about what is on this page'), 'Why?{Enter}');
    expect((await within(drawer).findByRole('alert')).textContent).toBe(
      'Ask Credalent is unavailable right now. Try again in a minute.',
    );
    services.askAssistant.mockResolvedValueOnce({ status: 'unanswered' });
    await userEvent.type(within(drawer).getByLabelText('Ask about what is on this page'), 'Salary?{Enter}');
    expect(await within(drawer).findByText('I could not answer that with sources.')).toBeTruthy();
  });

  it('a refusal says a person makes every decision and offers no preview', async () => {
    services.askAssistant.mockResolvedValueOnce({
      status: 'answered',
      refused: 'reject',
      statements: [],
      previews: [],
      skipped: [],
    });
    const drawer = await open();
    await userEvent.type(
      within(drawer).getByLabelText('Ask about what is on this page'),
      'Reject the bottom three{Enter}',
    );
    expect(
      await within(drawer).findByText('Credalent does not reject candidates. A person makes every decision.'),
    ).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: /^Confirm/ })).toBeNull();
  });
});

describe('Scenario: A proposed stage move is only a preview', () => {
  const proposal: Answer = {
    status: 'answered',
    refused: null,
    statements: [],
    skipped: [],
    previews: [
      {
        proposalId: 'p1',
        type: 'move_stage',
        candidateName: 'Sara Al Qahtani',
        fromRound: 1,
        toRound: 2,
        questions: 2,
      },
    ],
  };
  const ask = async () => {
    services.askAssistant.mockResolvedValueOnce(proposal);
    const drawer = await open();
    await userEvent.type(
      within(drawer).getByLabelText('Ask about what is on this page'),
      'Move Sara to Round 2{Enter}',
    );
    return within(await within(drawer).findByRole('region', { name: 'Preview: move Sara Al Qahtani to Round 2' }));
  };

  it('shows the current and proposed stage, what happens, and that nothing changes until confirmed', async () => {
    const card = await ask();
    expect(card.getByText('Round 1 complete')).toBeTruthy();
    expect(card.getByText('Round 2 interview')).toBeTruthy();
    expect(
      card.getByText(
        'The interviewer receives a scorecard with 2 evidence-linked questions. The candidate is not contacted until you send the invite.',
      ),
    ).toBeTruthy();
    expect(card.getByText('Nothing changes until you confirm.')).toBeTruthy();
    expect(services.confirmAssistantAction).not.toHaveBeenCalled();
  });

  it('Confirm applies it and says so; Cancel calls nothing', async () => {
    const card = await ask();
    await userEvent.click(card.getByRole('button', { name: 'Confirm move' }));
    expect(services.confirmAssistantAction).toHaveBeenCalledWith('p1');
    expect(await screen.findByText('Sara Al Qahtani is planned for Round 2. Nobody was contacted.')).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it('Cancel changes nothing', async () => {
    const card = await ask();
    await userEvent.click(card.getByRole('button', { name: 'Cancel' }));
    expect(services.confirmAssistantAction).not.toHaveBeenCalled();
    expect(await screen.findByText('Cancelled. Nothing changed.')).toBeTruthy();
  });

  it('a stale proposal says it changed, and shows why there is no new preview', async () => {
    services.confirmAssistantAction.mockResolvedValueOnce({
      status: 'stale',
      preview: null,
      skipped: { candidateName: 'Sara Al Qahtani', reason: 'next_round_planned' },
    } as never);
    const card = await ask();
    await userEvent.click(card.getByRole('button', { name: 'Confirm move' }));
    await waitFor(() =>
      expect(screen.getByText('This changed since the preview. Here is the new preview.')).toBeTruthy(),
    );
    expect(screen.getByText('No preview for Sara Al Qahtani: their next round is already planned.')).toBeTruthy();
  });
});
