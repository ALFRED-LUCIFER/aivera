// node --test infra/scripts (pr.yml): the KQL of every log alert and workbook tile (infra/monitoring/*.json, AIV-P1-124).
// Rates stay right under sampling because every count over Application Insights is sum(itemCount), and no query reads
// a candidate value or free text (AGENTS.md 1.2): only allowlisted keys, ids, counts, rates, latencies and percentages.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const monitoring = new URL('../monitoring/', import.meta.url);
const files = readdirSync(monitoring).filter((file) => file.endsWith('.json'));
const load = (prefix) =>
  files
    .filter((file) => file.startsWith(prefix))
    .flatMap((file) => JSON.parse(readFileSync(new URL(file, monitoring), 'utf8')).map((item) => ({ file, ...item })));
const alerts = load('alerts');
const tiles = load('workbook');
const redact = readFileSync(new URL('../../packages/observability/src/redact.ts', import.meta.url), 'utf8');
// The allowlist and the value-checked keys only, not the personal-data words further down the file.
const block = (start) => redact.slice(redact.indexOf(start)).split(/\n[\]}]/)[0];
const allowlist = block('const ALLOWED = [') + block('const LISTED');

// An Application Insights table read anywhere in the query (after `let` or `union` too); a sampled item stands for
// itemCount items.
const SAMPLED =
  /\b(requests|dependencies|traces|exceptions|customEvents|customMetrics|availabilityResults|pageViews)\s*[|,]/;
// Columns that hold free text or a person: messages, URLs, user and session ids, client addresses.
const FREE_TEXT =
  /\b(message|outerMessage|innermostMessage|details|url|user_\w+|session_Id|client_IP|operation_Name|email|score)\b/i;
const keysIn = (query) => [...query.matchAll(/customDimensions\[\s*"([^"]+)"\s*\]/g)].map((match) => match[1]);
// Allowlisted in packages/observability (quoted there), or an id key, which keeps opaque values only.
const allowed = (key) => allowlist.includes(`'${key}'`) || /(^|[._])id$/.test(key);

const queries = [
  ...alerts.map((alert) => ({ where: `${alert.file} ${alert.key}`, query: alert.query })),
  ...tiles.filter((tile) => tile.kql).map((tile) => ({ where: `${tile.file} ${tile.title}`, query: tile.kql })),
];

test('there are alerts and tiles to check, and the allowlist was found', () => {
  assert.ok(alerts.length >= 3 && tiles.length >= 9);
  assert.ok(allowlist.includes("'credalent.ai.task'") && allowlist.includes("'deployment.environment'"));
  assert.ok(!allowlist.includes("'phone'"), 'the personal-data words are not the allowlist');
});

// SAFETY: mutation check: web-5xx counted with count() and countif() -> this test failed
test('every count over Application Insights is sum(itemCount), so rates stay right under sampling', () => {
  for (const { where, query } of queries.filter((item) => SAMPLED.test(item.query))) {
    assert.match(query, /\bitemCount\b/, where);
    assert.doesNotMatch(query, /\bcount\(\)|\bcountif\(|\bdcount\(/, where);
  }
});

test('every query aggregates: counts, rates, latencies or percentages, never rows', () => {
  for (const { where, query } of queries) assert.match(query, /\|\s*summarize\b/, where);
});

// SAFETY: mutation check: added `message = any(message)` to the hourly requests tile -> this test failed
test('no query reads free text or a candidate value', () => {
  for (const { where, query } of queries) {
    assert.doesNotMatch(query, FREE_TEXT, where);
    assert.doesNotMatch(query, /customDimensions(?!\[\s*")/, `${where}: a custom dimension is read by its key`);
    for (const key of keysIn(query)) assert.ok(allowed(key), `${where}: ${key} is not allowlisted`);
  }
});

test('every log alert names its measure, threshold, severity and scope', () => {
  for (const alert of alerts) {
    assert.match(alert.query, new RegExp(`\\b${alert.measure} =`), alert.key);
    assert.equal(typeof alert.threshold, 'number', alert.key);
    assert.ok([1, 2].includes(alert.severity), `${alert.key}: the pilot's severity; non-prod runs at 3`);
    assert.ok(['appInsights', 'workspace'].includes(alert.scope), alert.key);
  }
});

// SAFETY: mutation check: dropped " · observed" from the first tile's title -> this test failed
test('every workbook tile states its basis: observed', () => {
  for (const tile of tiles) assert.match(tile.title, / · observed$/, tile.title);
});

// AIV-P1-125: one call cannot fire a quality alert, and an alert names what it fires for by its dimensions only.
// SAFETY: mutation check: dropped `| where calls >= 20` from ai-citation-rejected -> this test failed
test('every AI quality rate alert needs at least 20 calls, and each dimension is a column the query keeps', () => {
  for (const alert of alerts.filter((a) => a.file === 'alerts-ai-quality.json')) {
    if (alert.key !== 'ai-cost') assert.match(alert.query, /\| where \w+ >= 20 \|/, alert.key);
    for (const dimension of alert.dimensions ?? [])
      assert.match(alert.query, new RegExp(`\\| project [^|]*\\b${dimension}\\b`), `${alert.key}: ${dimension}`);
  }
});
