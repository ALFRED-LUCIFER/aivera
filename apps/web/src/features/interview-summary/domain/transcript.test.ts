import { describe, expect, it } from 'vitest';
import { docxParagraphsToCues, speakersOf, toMs, toTranscriptLines, vttToCues } from './transcript.ts';

// AIV-P2-099: a transcript's timed lines and speaker roles, read in the browser. Synthetic cast only.

const VTT = [
  'WEBVTT',
  '',
  'NOTE written by Teams',
  '',
  '1',
  '00:14:02.000 --> 00:14:05.500',
  '<v Speaker 1>Did you build the evaluation set?</v>',
  '',
  '2',
  '00:14:06.000 --> 00:14:12.250',
  '<v Speaker 2>I built a 200-question set &amp; graded it.</v>',
  '',
  '3',
  '00:14:13.000 --> 00:14:14.000',
  '[inaudible]',
  '',
].join('\n');

describe('vttToCues', () => {
  it('reads each cue with its speaker and times; a cue with no speaker has none', () => {
    expect(vttToCues(VTT)).toEqual([
      { speaker: 'Speaker 1', startMs: 842_000, endMs: 845_500, text: 'Did you build the evaluation set?' },
      { speaker: 'Speaker 2', startMs: 846_000, endMs: 852_250, text: 'I built a 200-question set & graded it.' },
      { speaker: null, startMs: 853_000, endMs: 854_000, text: '[inaudible]' },
    ]);
  });

  it('reads a Zoom cue\'s leading "Name: "', () => {
    expect(vttToCues('WEBVTT\n\n00:01.000 --> 00:02.000\nLina Panel: Hello.')).toEqual([
      { speaker: 'Lina Panel', startMs: 1000, endMs: 2000, text: 'Hello.' },
    ]);
  });
});

describe('toTranscriptLines', () => {
  // SAFETY: mutation check: sent `speaker` in each line -> this test failed (a label left the browser)
  it('maps the chosen speaker to candidate, the others to interviewer, none to unclear, and sends no label', () => {
    const lines = toTranscriptLines(vttToCues(VTT), 'Speaker 2');
    expect(lines.map((l) => l.role)).toEqual(['interviewer', 'candidate', 'unclear']);
    expect(JSON.stringify(lines)).not.toMatch(/Speaker [12]/);
  });
});

describe('docx and labels', () => {
  it('drops paragraphs before the first turn, and lists the labels in order', () => {
    const cues = docxParagraphsToCues(['Meeting', 'Speaker 1  0:03', 'Hello.', 'Speaker 2  1:05', 'Hi.']);
    expect(cues.map((c) => [c.speaker, c.startMs, c.endMs])).toEqual([
      ['Speaker 1', 3000, 65_000],
      ['Speaker 2', 65_000, 65_000],
    ]);
    expect(speakersOf(cues)).toEqual(['Speaker 1', 'Speaker 2']);
  });

  it('reads times with and without hours and milliseconds', () => {
    expect([toMs('0:03'), toMs('1:00:05'), toMs('00:00:01.5'), toMs('soon')]).toEqual([3000, 3_605_000, 1500, NaN]);
  });
});
