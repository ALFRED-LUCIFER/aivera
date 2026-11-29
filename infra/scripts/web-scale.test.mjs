// node --test infra/scripts (pr.yml): the web app keeps one replica in every environment (AIV-P1-189). At zero, the
// first click after five idle minutes waited on a cold start and the page failed to load. A source check.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const web = readFileSync(new URL('../modules/web.bicep', import.meta.url), 'utf8');

// SAFETY: mutation check: set web.bicep's minReplicas back to 0 -> this test failed
test('the web app never scales to zero', () => {
  const scale = web.match(/^\s*scale: \{ minReplicas: (\d+), maxReplicas: (\d+) \}/m);
  assert.ok(scale, 'web.bicep sets its scale on one line');
  assert.equal(Number(scale[1]), 1);
});
