import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_MAX_BYTES } from '../domain/summary.ts';
import { readTranscript } from './readTranscript.ts';

// AIV-P2-097: a call transcript read in the browser. Synthetic cast only (Lina Panel).

describe('readTranscript', () => {
  it('reads a .vtt as speaker text and a .txt as it is', async () => {
    const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\n<v Lina Panel>Hello.</v>\n';
    await expect(readTranscript(new File([vtt], 'call.vtt'))).resolves.toEqual({ text: 'Lina Panel: Hello.' });
    await expect(readTranscript(new File(['Daniel built the set.'], 'notes.txt'))).resolves.toEqual({
      text: 'Daniel built the set.',
    });
  });

  // SAFETY: mutation check: removed the size check from `readTranscript` -> this test failed (the file was read)
  it('does not read a file too large to be a 60,000-character transcript', async () => {
    const big = new File(['a'.repeat(TRANSCRIPT_MAX_BYTES + 1)], 'call.txt');
    await expect(readTranscript(big)).resolves.toEqual({ error: 'summary_too_long' });
  });
});
