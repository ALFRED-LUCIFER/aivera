import { describe, expect, it } from 'vitest';
import { candidateView, requestReply } from './candidate.ts';

// AIV-P1-239: the candidate card's view model from get_candidate_evidence's structured content. Synthetic cast only.

const ORIGIN = 'https://app.credalent.example';
const SARA = '00000000-0000-4000-8000-000000000001';
const JOB = '0d3c1b52-7a4e-4f61-9b2a-5c8e7d6f1a20';
const citation = { kind: 'Repository', label: 'llm-eval-harness', date: '2026-11-20', link: `${ORIGIN}/x#e` };
const backed = {
  provenance: 'Sent by the candidate',
  strength: 'Strong',
  provenanceKind: 'submitted' as const,
  strengthKind: 'strong' as const,
  counts: 'backed' as const,
  text: 'Repository · llm-eval-harness · Strong · Sent by the candidate',
  citation,
};
const claim = {
  ...backed,
  provenance: 'Claim, not yet shown in work',
  strength: 'Claim only',
  provenanceKind: 'claim',
  strengthKind: 'claim',
  counts: 'claimed',
  text: 'CV claim · nothing to inspect · counts zero',
  citation: { ...citation, kind: 'CV' },
};
const content = {
  candidateId: SARA,
  jobId: JOB,
  name: 'Sara Al Qahtani',
  state: 'assessed',
  basis: 'observed',
  score: { backed: 36, upTo: 64, basis: 'observed', text: '36 of 100 backed by evidence · up to 64 if claims hold' },
  competencies: [
    {
      name: 'Evaluation design',
      proven: 3,
      upTo: 4,
      needed: 4,
      text: 'Proven 3 of 5. Up to 4 if claims hold. The job needs 4: 1 short.',
      limits: ['Authorship unverified.'],
      evidence: [backed, claim],
    },
  ],
  gaps: [{ competency: 'Evaluation design', nextStep: 'Request evidence' }],
  link: `${ORIGIN}/app/candidates/${SARA}?job=${JOB}`,
  summary: 'ignored',
};

describe('the candidate card view model', () => {
  it('takes the scores, competencies and gaps as the tool gave them', () => {
    const view = candidateView(content);
    expect(view).toMatchObject({ name: 'Sara Al Qahtani', basis: 'observed', score: { backed: 36, upTo: 64 } });
    expect(view?.competencies[0]?.evidence.map((e) => e.counts)).toEqual(['backed', 'claimed']);
    expect(view?.gaps).toEqual([{ competency: 'Evaluation design' }]);
  });

  it("claims never add to the backed bar: the backed score is the tool's, and a claim stays a claim", () => {
    const view = candidateView(content);
    expect(view?.score?.backed).toBe(36);
    expect(view?.competencies[0]?.evidence.map((e) => [e.counts, e.strengthKind])).toEqual([
      ['backed', 'strong'],
      ['claimed', 'claim'],
    ]);
  });

  it('Scenario: Not assessed yet: no score, basis not yet available', () => {
    const view = candidateView({
      ...content,
      state: 'reading',
      basis: 'not_yet_available',
      score: null,
      competencies: [],
      gaps: [],
    });
    expect(view).toMatchObject({ state: 'reading', basis: 'not-available', score: null });
    // A score that slipped into a not-assessed result is still not shown.
    expect(candidateView({ ...content, state: 'awaiting_rubric' })?.score).toBeNull();
  });

  it("shows nothing for content that is not a candidate's evidence", () => {
    expect(candidateView({ jobId: JOB, candidates: [] })).toBeNull();
    expect(candidateView({ ...content, link: 'not a url' })).toBeNull();
    expect(candidateView({ ...content, link: 'javascript:alert(1)' })).toBeNull();
  });
});

describe("request_evidence's reply to the card", () => {
  // SAFETY: mutation check: requestReply returned the preview's confirmationId -> this test failed
  it('a preview is its text and the Credalent page where a person sends it, never its confirmationId', () => {
    const preview = {
      summary: 'Request evidence from Sara…\nNothing is sent until you confirm.',
      confirmationId: 'c1',
      link: content.link,
    };
    expect(requestReply({ structuredContent: preview })).toEqual({
      text: preview.summary,
      preview: true,
      link: content.link,
    });
  });

  it('a refusal is its text, never a preview', () => {
    const text = 'Nothing rests on a claim for Sara Al Qahtani on this job, so there is nothing to request.';
    expect(requestReply({ isError: true, content: [{ type: 'text', text }] })).toEqual({
      text,
      preview: false,
      link: null,
    });
    expect(requestReply({ isError: true })).toBeNull();
  });
});
