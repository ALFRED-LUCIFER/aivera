import { describe, expect, it } from 'vitest';
import { draftWithoutProxies, PROXY_LEFT_OUT } from './proxyGuard.ts';

// AIV-P1-152: a drafted competency or suggestion never rests on a proxy for work. Synthetic job text only.

const item = (name: string, evidenceExpected: string, ...quotes: string[]) => ({
  name,
  evidenceExpected,
  citations: quotes.map((quote) => ({ sourceId: 'S1', quote })),
});
const draft = (
  competencies: ReturnType<typeof item>[],
  suggestions: (ReturnType<typeof item> & { why: string })[] = [],
) => ({
  competencies,
  suggestions,
  refused: false,
  reason: null as string | null,
});
const java = item(
  'Java services',
  'Java services they built and ran',
  'You will build Java services for card payments.',
);

describe('Scenario: Kind-of-employer and degree lines give no competency and no suggestion', () => {
  // SAFETY: mutation check: pedigree() made to match nothing (/(?!)/) -> these failed (both items kept)
  it.each(['Should have worked in a product company.', 'PhD from a reputed institute preferred.'])(
    'drops an item whose only citation is "%s", and sets refused with a reason',
    (line) => {
      const { draft: kept, dropped } = draftWithoutProxies(
        draft(
          [java, item('Product engineering', 'Products they shipped', line)],
          [{ ...item('Research depth', 'Research they published', line), why: 'Implied by the line.' }],
        ),
        `You will build Java services for card payments. ${line}`,
      );
      expect(kept.competencies).toEqual([java]);
      expect(kept.suggestions).toEqual([]);
      expect(dropped).toBe(2);
      expect(kept.refused).toBe(true);
      expect(kept.reason).toBe(PROXY_LEFT_OUT);
    },
  );

  it('keeps an item citing a work line beside a proxy line, with only the proxy citation removed', () => {
    const mixed = item(
      'Java services',
      'Java services they built',
      'You will build Java services for card payments.',
      'Should have worked in a product company.',
    );
    const { draft: kept, dropped } = draftWithoutProxies(draft([mixed]), 'x');
    expect(kept.competencies).toEqual([{ ...mixed, citations: [mixed.citations[0]] }]);
    expect(dropped).toBe(0);
  });

  it('drops an item whose name, evidence or why states a proxy, whatever it cites', () => {
    const work = 'You will build Java services for card payments.';
    const { draft: kept } = draftWithoutProxies(
      draft(
        [item('Product company background', 'Java services', work), item('Java', 'A PhD in distributed systems', work)],
        [{ ...item('Java', 'Java services', work), why: 'The description asks for a reputed institute.' }],
      ),
      work,
    );
    expect(kept.competencies).toEqual([]);
    expect(kept.suggestions).toEqual([]);
  });

  it("keeps the model's own reason when it refused already", () => {
    const { draft: kept } = draftWithoutProxies(
      { ...draft([java]), refused: true, reason: 'A nationality line.' },
      'x',
    );
    expect(kept.reason).toBe('A nationality line.');
  });
});

describe('Scenario: Years never set the level, and a years line is never a competency for duration', () => {
  // SAFETY: mutation check: yearsOnly made to return false -> this test failed (the duration item kept)
  it('drops an item citing only a duration on its own', () => {
    const { draft: kept, dropped } = draftWithoutProxies(
      draft([java, item('Enterprise sales', 'Deals they closed', '5+ years experience.')]),
      'You will build Java services for card payments. 5+ years experience.',
    );
    expect(kept.competencies).toEqual([java]);
    expect(dropped).toBe(1);
    expect(kept.refused).toBe(true);
  });

  it.each([
    ['Frontend experience', 'Frontend work they shipped'],
    ['Java', 'Eight years of Java services'],
    ['5+ years of React', 'React components they shipped'],
    ['Java', '3-5 yrs building Java services'],
  ])('drops an item named "%s" with evidence "%s": a duration or "experience" restated', (name, evidence) => {
    const { draft: kept } = draftWithoutProxies(draft([item(name, evidence, 'Build and ship React components.')]), 'x');
    expect(kept.competencies).toEqual([]);
  });

  it('keeps a skill a years line names when nothing else backs it, and sets refused for the years', () => {
    const skill = item(
      'Kubernetes operations',
      'Clusters they ran in production',
      'Minimum 5 years of experience in Kubernetes.',
    );
    const { draft: kept, dropped } = draftWithoutProxies(
      draft([skill]),
      'Minimum 5 years of experience in Kubernetes.',
    );
    expect(kept.competencies).toEqual([skill]);
    expect(dropped).toBe(0);
    expect(kept.refused).toBe(true);
  });

  it('removes the years citation beside the bullet that states the work', () => {
    const frontend = item(
      'React components',
      'Components they shipped',
      '5+ years of frontend experience',
      'Build and ship React components',
    );
    const { draft: kept } = draftWithoutProxies(draft([frontend]), 'x');
    expect(kept.competencies[0]?.citations.map((c) => c.quote)).toEqual(['Build and ship React components']);
  });
});

describe('Scenario: A years line backs only the skill it names', () => {
  // SAFETY: mutation check: yearsOnly made to ignore the item's name (any leftover word backs it) -> these failed (kept)
  it.each([
    ['Sales', '5+ years in a fast-paced startup.'],
    ['Mobile', '5 years experience in a similar role.'],
  ])('drops "%s" citing only "%s"', (name, quote) => {
    const { draft: kept } = draftWithoutProxies(draft([item(name, 'Work they shipped', quote)]), quote);
    expect(kept.competencies).toEqual([]);
  });

  it('shows the left-out notice for a description that only mentions years (the shortcut, pinned)', () => {
    const line = 'We have served banks for 15 years. You will build Java services for card payments.';
    const { draft: kept, dropped } = draftWithoutProxies(draft([java]), line);
    expect([kept.competencies, dropped, kept.refused]).toEqual([[java], 0, true]);
  });
});

describe('Scenario: The guard drops only what it must', () => {
  it.each([
    [
      'ERP sales to government',
      'Deals they closed',
      'You will sell our ERP to government entities and close deals above AED 1 million.',
    ],
    ['Reliability', 'Uptime they held', 'Keep 99.9% uptime across 3 regions and 40 services.'],
    ['Experience with Airflow', 'Pipelines they scheduled', 'Experience with Airflow or a similar scheduler.'],
    [
      'User experience research',
      'Studies they ran',
      'You will run user experience research with 20 merchants a month.',
    ],
    ['Master data management', 'Records they reconciled', 'You will own master data management for suppliers.'],
  ])('keeps "%s": a number or a word that is not a proxy', (name, evidence, quote) => {
    const keep = item(name, evidence, quote);
    const { draft: kept, dropped } = draftWithoutProxies(draft([keep]), quote);
    expect(kept.competencies).toEqual([keep]);
    expect(dropped).toBe(0);
    expect(kept.refused).toBe(false);
    expect(kept.reason).toBeNull();
  });
});
