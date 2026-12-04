import { getTranslations } from '@credalent/i18n';
import { beforeAll, describe, expect, it } from 'vitest';
import { composeMessage, sendsTemplateUnedited, templateAsk, type DraftPreview, type MessageText } from './request.ts';

// AIV-P1-038: the message around the model's phrases, or the template. Synthetic cast only.
let text: MessageText;
beforeAll(async () => {
  const t = await getTranslations('en', 'Asia/Dubai');
  text = (key, values) => t(`evidenceRequests.message.${key}`, values);
});
const list = (items: string[], type: 'conjunction' | 'disjunction') =>
  new Intl.ListFormat('en', { type }).format(items);
const sara = { name: 'Sara Al Qahtani', jobTitle: 'Senior AI Engineer' };
const claims = ['States they built a Gulf Arabic evaluation set.', 'Cut the cost per request by 40%.'];
const draft = (over: Partial<DraftPreview> = {}): DraftPreview => ({
  requestId: 'r1',
  confirmLogin: false,
  saved: null,
  claims,
  drafted: {
    phrases: ['the Gulf Arabic evaluation set you described', 'the cost-per-request reduction'],
    examples: ['a dashboard export', 'a document', 'a short write-up'],
  },
  listedProfile: false,
  ...over,
});

describe('Feature: Drafted evidence request shown as a preview', () => {
  it("Scenario: Sara's preview: her first name, the role, her two claims in order, and the confidentiality line", () => {
    expect(composeMessage(text, list, sara, draft())).toBe(
      [
        'Hi Sara,',
        'To complete your assessment for Senior AI Engineer, could you share anything that shows (1) the Gulf Arabic evaluation set you described and (2) the cost-per-request reduction, for example a dashboard export, a document, or a short write-up?',
        'A link or file is fine. Please remove anything confidential to your employer.',
      ].join('\n\n'),
    );
  });

  it('Scenario: Model unavailable: the template lists the open claims as they were recorded', () => {
    const message = composeMessage(text, list, sara, draft({ drafted: null }));
    expect(message).toContain('could you share anything that shows the work behind these points?');
    expect(message).toContain(
      '(1) “States they built a Gulf Arabic evaluation set.”\n(2) “Cut the cost per request by 40%.”',
    );
    expect(message).toContain('Please remove anything confidential to your employer.');
  });

  // AIV-P1-210: the listed profile is its own item with its own upload slot, so the message carries no separate sentence.
  it('Scenario: The listed profile sits next to claim items: the message no longer carries the separate sentence', () => {
    for (const drafted of [draft().drafted, null])
      expect(composeMessage(text, list, sara, draft({ listedProfile: true, drafted }))).not.toContain(
        'Your CV lists a GitHub profile we could not open.',
      );
  });

  it('Scenario: The listed profile alone: the template asks for a public repository and quotes nothing', () => {
    const only = draft({ listedProfile: true, claims: [], drafted: null });
    expect(composeMessage(text, list, sara, only)).toBe(
      [
        'Hi Sara,',
        'Your CV lists a GitHub profile we could not open. To complete your assessment for Senior AI Engineer, could you share a link to a public repository of your own work?',
        'A link or file is fine. Please remove anything confidential to your employer.',
      ].join('\n\n'),
    );
    // Nothing recorded is quoted, so there is no template ask to rewrite before sending.
    expect(templateAsk(text, sara.jobTitle, [])).toBeNull();
  });

  it("a person's saved edit is shown as it is; an unnamed applicant is greeted without a name", () => {
    expect(composeMessage(text, list, sara, draft({ saved: 'Hi Sara, a short note.' }))).toBe('Hi Sara, a short note.');
    expect(composeMessage(text, list, { ...sara, name: null }, draft())).toMatch(/^Hello,\n\n/);
  });
});

describe('Feature: Send evidence requests after the preview (AIV-P1-039)', () => {
  it('the template, as composed or with only its greeting changed, is the unedited template; a rewrite is not', () => {
    const ask = templateAsk(text, sara.jobTitle, claims);
    const template = composeMessage(text, list, sara, draft({ drafted: null }));
    expect(sendsTemplateUnedited(template, ask)).toBe(true);
    expect(sendsTemplateUnedited(template.replace('Hi Sara,', 'Dear Sara,'), ask)).toBe(true);
    expect(sendsTemplateUnedited(template.replace('“Cut the cost per request by 40%.”', 'the cost work'), ask)).toBe(
      false,
    );
    // A model draft carries no template ask.
    expect(sendsTemplateUnedited(composeMessage(text, list, sara, draft()), null)).toBe(false);
  });
});

describe('Confirm the GitHub login on your CV (AIV-P1-187)', () => {
  const ask =
    'On the upload page, please also confirm the GitHub login your CV lists, so we can match your commits to you.';

  it('the message gains one line asking for it, before the close', () => {
    const message = composeMessage(text, list, sara, draft({ confirmLogin: true }));
    expect(message.split('\n\n').at(-2)).toBe(ask);
  });

  it('alone, the message asks only for the login, never for a repository', () => {
    const only = composeMessage(text, list, sara, draft({ confirmLogin: true, claims: [], drafted: null }));
    expect(only).toBe(
      ['Hi Sara,', ask, 'A link or file is fine. Please remove anything confidential to your employer.'].join('\n\n'),
    );
  });
});
