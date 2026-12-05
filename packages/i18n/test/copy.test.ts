import { describe, expect, it } from 'vitest';
import en from '../messages/en.json' with { type: 'json' };

// Product voice rules for every user-facing message (AIV-P2-066, PRODUCT.md, AGENTS.md 1.7).
const flatten = (o: object, prefix = ''): [string, string][] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'string' ? [[prefix + k, v] as [string, string]] : flatten(v as object, `${prefix}${k}.`),
  );
const messages = flatten(en);
const withoutArgs = (text: string) => text.replace(/\{\w+\}/g, '');
const message = (key: string) => messages.find(([k]) => k === key)?.[1] ?? '';
const matching = (test: (text: string) => boolean) => messages.filter(([, text]) => test(text)).map(([key]) => key);

// "Role" is right where it names a workspace member's role, never a job.
const MEMBER_ROLE_KEYS = new Set([
  'emails.memberInvitation.preheader',
  'members.table.role',
  'members.actions.roleFor',
  'members.actions.changeRole',
  'members.invite.role',
  // The MCP tool whoami returns the member's own role (AIV-P1-226).
  'mcp.tools.whoami',
  // list_workspaces returns the member's role in each workspace (AIV-P1-229).
  'mcp.tools.list_workspaces',
]);

// SAFETY: mutation check: put "Free to browse and apply. Always." back in candidate.home.free -> "Always." failed
describe('the message catalogue', () => {
  it.each([
    // Build talk
    'next request',
    'packages/ai/evals',
    'opaque id',
    'in this environment yet',
    'golden cases',
    // Promises without a basis
    'about two minutes',
    'five or six',
    'answered in minutes',
    'interview fewer people',
    'Always.',
    'still honest',
  ])('never says "%s"', (phrase) => {
    expect(matching((text) => text.toLowerCase().includes(phrase.toLowerCase()))).toEqual([]);
  });

  it('says "job", "hiring owner" and "industry pack": never "role" for a job, "hiring manager" or "domain pack"', () => {
    expect(
      matching((text) => /\broles?\b/i.test(withoutArgs(text))).filter((key) => !MEMBER_ROLE_KEYS.has(key)),
    ).toEqual([]);
    expect(matching((text) => /hiring managers?|domain packs?/i.test(text))).toEqual([]);
  });

  it('says a load failure one way: "We could not load <thing>. Try again."', () => {
    expect(
      matching((text) => /could not (be )?load/i.test(text) && !/^We could not load .+\. Try again\.$/.test(text)),
    ).toEqual([]);
  });

  it('ends progress text with an ellipsis', () => {
    expect(
      matching((text) => /^(Loading|Saving|Reading|Checking|Uploading)\b/.test(text) && !text.includes('…')),
    ).toEqual([]);
  });

  it('hard-codes no year', () => {
    expect(matching((text) => /\b20\d\d\b/.test(text))).toEqual([]);
  });

  it('uses no semicolons, as the design canvas does: a full stop or a comma instead', () => {
    expect(matching((text) => text.includes(';'))).toEqual([]);
  });

  // AIV-P1-165 §15: the recruiter app uses plain words. The website (home), the candidate site and the operator
  // console keep their own copy for now.
  const RECRUITER = messages.filter(([key]) => !/^(home|candidate|ops)\./.test(key));
  it.each([
    'rubric',
    'backed score',
    'hatched',
    'upright mark',
    'independently corroborated',
    'candidate-submitted',
    'awaiting validation',
    'contradictory',
    'evidence coverage',
    "meets the job's need",
    'trade-off',
    'snapshot',
    'panel',
    'evidence profile',
    'confidence',
    'needs live verification',
    'structured screen',
    'evidence defence',
  ])('the recruiter app never says "%s"', (phrase) => {
    expect(RECRUITER.filter(([, text]) => text.toLowerCase().includes(phrase)).map(([key]) => key)).toEqual([]);
  });

  // SAFETY: mutation check: "Claim, not yet shown in work" written as "Not yet shown in work" -> this test failed
  it('keeps rule 1.6 in plain words: a claim is still called a claim, and its zero travels with it', () => {
    expect(message('evidence.provenance.claim')).toMatch(/^Claim\b/);
    for (const key of [
      'ranking.reason.claimLevel',
      'ranking.intro',
      'candidateProfile.claimLimit',
      'decisionPack.top.order',
    ]) {
      expect(message(key), key).toMatch(/claim/i);
      expect(message(key), key).toMatch(/counts (0|zero)/i);
    }
  });

  // SAFETY: mutation check: "not yet checked" dropped from evidenceProfile.simple.barClaimed -> this test failed
  it('keeps rule 1.6 in Simple mode: a claim is always said to be from the CV and not yet checked', () => {
    for (const key of [
      'evidenceProfile.simple.strengthCv',
      'evidenceProfile.simple.legend',
      'evidenceProfile.simple.barClaimed',
      'ranking.simple.strengthCv',
      'ranking.simple.panel.legend',
    ]) {
      expect(message(key), key).toMatch(/from the CV, not yet checked/);
    }
  });

  it('shows every score with its scale ("31 of 100")', () => {
    for (const key of ['score.backed', 'score.backedUpTo', 'score.backedUpToCompact', 'score.ofHundred']) {
      expect(message(key), key).toMatch(/\{(backed|score)\} of 100/);
    }
  });
});
