import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { walk } from './rules.ts';

/**
 * Who may be named as the person moving a stage (AIV-P1-032): the store's guard lets only `kind: 'user'` reach
 * "Not advanced", so a user actor is built only from the signed-in member (`ctx.userId`) or, in the decision stage job
 * alone, from the hiring owner's recorded decision (`decidedBy`). Any other worker job, schedule or assistant tool
 * building one is reported.
 */
const ALLOWED: Record<string, string> = { 'modules/intake/src/application/decisions.ts': 'decidedBy' };

function userActorsNotFromAPerson(root: string): string[] {
  const found: string[] = [];
  for (const path of walk(join(root, 'modules/intake/src'))) {
    if (!path.endsWith('.ts') || path.endsWith('.test.ts')) continue;
    const file = relative(root, path).split('\\').join('/');
    for (const [, userId] of readFileSync(path, 'utf8').matchAll(/kind:\s*'user',\s*userId:\s*([^,}\s]+)/g))
      if (userId !== 'ctx.userId' && userId !== ALLOWED[file]) found.push(`${file} ${userId}`);
  }
  return found;
}

describe('Scenario: The worker cannot reject (AIV-P1-032): only a person is named as the mover', () => {
  // SAFETY: mutation check: added a consumer building `{ kind: 'user', userId: 'worker' }` to modules/intake/src/composition.ts -> this test failed
  it('today every user stage actor is the signed-in member or the recorded decision’s hiring owner', () => {
    expect(userActorsNotFromAPerson(join(import.meta.dirname, '..', '..', '..'))).toEqual([]);
  });

  // SAFETY: mutation check: reported only a userId other than ctx.userId when never allowed (`&& false`) -> this test failed
  it('a worker job that builds a user actor for itself is reported', () => {
    expect(userActorsNotFromAPerson(join(import.meta.dirname, '..', 'fixtures', 'stage-actors'))).toEqual([
      "modules/intake/src/application/sweep.ts 'system-sweep'",
    ]);
  });
});
