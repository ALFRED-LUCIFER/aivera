import { getTranslations } from '@credalent/i18n';
import { beforeAll, describe, expect, it } from 'vitest';
import { composeMessage, type DraftPreview, type MessageText } from './request.ts';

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
  saved: null,
  claims,
  drafted: {
    phrases: ['the Gulf Arabic evaluation set you described', 'the cost-per-request reduction'],
    examples: ['a dashboard export', 'a document', 'a short write-up'],
  },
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

  it("a person's saved edit is shown as it is; an unnamed applicant is greeted without a name", () => {
    expect(composeMessage(text, list, sara, draft({ saved: 'Hi Sara, a short note.' }))).toBe('Hi Sara, a short note.');
    expect(composeMessage(text, list, { ...sara, name: null }, draft())).toMatch(/^Hello,\n\n/);
  });
});
