import { describe, expect, it } from 'vitest';
import { vttToText } from './summary.ts';

// AIV-P2-097: a call transcript read in the browser. Synthetic cast only (Lina Panel interviews Daniel Novak).

// SAFETY: mutation check: `vttToText` kept timing lines (the `timing + 1` slice became `0`) -> this test failed
describe('vttToText: a Teams, Zoom or Meet transcript as speaker text', () => {
  it('drops the header, NOTE blocks, cue numbers and timings, and keeps who said what', () => {
    const vtt = [
      'WEBVTT',
      '',
      'NOTE exported by the meeting app',
      '',
      '1',
      '00:00:01.000 --> 00:00:04.500',
      '<v Lina Panel>How did you grade the answers?</v>',
      '',
      'a1b2-3',
      '00:00:05.000 --> 00:00:09.000 align:start',
      '<v.loud Daniel Novak>I built the 200-question set</v>',
      '<v Daniel Novak>and graded each answer by hand.',
      '',
      '3',
      '00:00:10.000 --> 00:00:12.000',
      'Lina Panel: Thank you.',
      '',
    ].join('\r\n');
    expect(vttToText(vtt)).toBe(
      [
        'Lina Panel: How did you grade the answers?',
        'Daniel Novak: I built the 200-question set',
        'Daniel Novak: and graded each answer by hand.',
        'Lina Panel: Thank you.',
      ].join('\n'),
    );
  });

  it("reads WebVTT's escapes back, so a quoted note never shows &amp;", () => {
    expect(vttToText('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nQ&amp;A on p95 &lt; 300 ms&nbsp;&gt; target')).toBe(
      'Q&A on p95 < 300 ms > target',
    );
  });

  it('a file with a byte-order mark and no cues reads as nothing', () => {
    expect(vttToText('\uFEFFWEBVTT\n\nNOTE nothing said\n')).toBe('');
  });
});
