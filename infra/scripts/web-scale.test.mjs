// node --test infra/scripts (pr.yml): the web app keeps one replica in every environment (AIV-P1-189). At zero, the
// first click after five idle minutes waited on a cold start and the page failed to load. A source check.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const scale = (file) => {
  const path = `infra/modules/${file}`;
  const found = readFileSync(new URL(`../modules/${file}`, import.meta.url), 'utf8').match(
    /^\s*scale: \{ minReplicas: (\d+), maxReplicas: (\d+) \}/m,
  );
  assert.ok(found, `${path} sets its scale on one line`);
  return { path, min: Number(found[1]), max: Number(found[2]) };
};

// SAFETY: mutation check: set web.bicep's minReplicas back to 0 -> this test failed
test('the web app keeps exactly one replica', () => {
  const { path, min, max } = scale('web.bicep');
  assert.equal(min, 1, path);
  assert.equal(max, 1, path);
});

test('the AI service still scales to zero and the worker keeps its one replica', () => {
  const ai = scale('ai-service.bicep');
  assert.deepEqual([ai.min, ai.max], [0, 2], ai.path);
  const worker = scale('worker.bicep');
  assert.deepEqual([worker.min, worker.max], [1, 1], worker.path);
});
