import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { TRANSCRIPT_MAX_BYTES } from '../domain/summary.ts';
import { readTranscript } from './readTranscript.ts';

// AIV-P2-097, AIV-P2-099: a call transcript read in the browser. Synthetic cast only (Lina Panel, Daniel Novak).

/** A one-entry zip of `name` (deflated), as Word writes a .docx: enough for the reader, which skips the CRC. */
function zip(name: string, content: string): Uint8Array<ArrayBuffer> {
  const data = deflateRawSync(Buffer.from(content));
  const nameBytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralAt = local.length + nameBytes.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(centralAt, 16);
  return new Uint8Array(Buffer.concat([local, nameBytes, data, central, nameBytes, end]));
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe('readTranscript', () => {
  it('reads a .vtt as speaker text with its timed lines, and a .txt as it is', async () => {
    const vtt = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\n<v Lina Panel>Hello.</v>\n';
    await expect(readTranscript(new File([vtt], 'call.vtt'))).resolves.toEqual({
      text: 'Lina Panel: Hello.',
      cues: [{ speaker: 'Lina Panel', startMs: 1000, endMs: 2500, text: 'Hello.' }],
    });
    await expect(readTranscript(new File(['Daniel built the set.'], 'notes.txt'))).resolves.toEqual({
      text: 'Daniel built the set.',
      cues: null,
    });
  });

  it('reads a Teams .docx export: each "Speaker  0:01:05" turn, its words, and its end at the next turn', async () => {
    const xml = `<w:document><w:body>${[
      'Round 1 · Senior AI Engineer',
      'Lina Panel   0:00:03',
      'Tell me about the evaluation work.',
      'Daniel Novak   0:01:05',
      'I built the set &amp; graded every answer.',
    ]
      .map(paragraph)
      .join('')}</w:body></w:document>`;
    const file = new File([zip('word/document.xml', xml)], 'round-1.docx');
    await expect(readTranscript(file)).resolves.toEqual({
      text: 'Lina Panel: Tell me about the evaluation work.\nDaniel Novak: I built the set & graded every answer.',
      cues: [
        { speaker: 'Lina Panel', startMs: 3000, endMs: 65_000, text: 'Tell me about the evaluation work.' },
        { speaker: 'Daniel Novak', startMs: 65_000, endMs: 65_000, text: 'I built the set & graded every answer.' },
      ],
    });
  });

  it('a .docx that is not a zip is not read', async () => {
    await expect(readTranscript(new File(['not a zip'], 'round-1.docx'))).resolves.toEqual({ error: 'failed' });
  });

  it('reads an hour-long Teams export: a file far over 240 KB whose speaker text fits 60,000 characters', async () => {
    // Teams writes a GUID cue id, a timing line and a voice tag around every short cue.
    const cues = Array.from(
      { length: 3000 },
      (_, n) => `${crypto.randomUUID()}/${n}-0\n00:00:01.000 --> 00:00:04.000\n<v Lina Panel>Yes.</v>\n`,
    );
    const vtt = `WEBVTT\n\n${cues.join('\n')}`;
    expect(vtt.length).toBeGreaterThan(240_000);
    const read = await readTranscript(new File([vtt], 'call.vtt'));
    if (!('text' in read)) throw new Error('the transcript was not read');
    expect(read.text.length).toBeLessThan(60_000);
  });

  // SAFETY: mutation check: removed the size check from `readTranscript` -> this test failed (the file was read)
  it('does not read a file too large to be a transcript', async () => {
    const big = new File(['a'.repeat(TRANSCRIPT_MAX_BYTES + 1)], 'call.txt');
    await expect(readTranscript(big)).resolves.toEqual({ error: 'summary_too_long' });
  });
});
