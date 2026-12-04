import { TRANSCRIPT_MAX_BYTES, vttToText, type SummaryErrorKey } from '../domain/summary.ts';
import { cuesToText, documentXmlParagraphs, docxParagraphsToCues, vttToCues, type Cue } from '../domain/transcript.ts';

/**
 * A transcript file read in the browser (AIV-P2-097, AIV-P2-099): its text for the summary box, and for a WebVTT or a
 * Teams `.docx` export its timed lines (`cues`, null for plain text). Nothing of the file, its name included, leaves
 * the browser here. A file over `TRANSCRIPT_MAX_BYTES` is not read; the text's own bound is checked after.
 */
export async function readTranscript(
  file: File,
): Promise<{ text: string; cues: Cue[] | null } | { error: SummaryErrorKey }> {
  if (file.size > TRANSCRIPT_MAX_BYTES) return { error: 'summary_too_long' };
  if (/\.docx$/i.test(file.name)) {
    const xml = await docxDocument(file).catch(() => null);
    if (xml === null) return { error: 'failed' };
    const cues = docxParagraphsToCues(documentXmlParagraphs(xml));
    return { text: cuesToText(cues), cues };
  }
  const read = await file.text().catch(() => null);
  if (read === null) return { error: 'failed' };
  if (/\.vtt$/i.test(file.name) || read.startsWith('WEBVTT')) return { text: vttToText(read), cues: vttToCues(read) };
  return { text: read, cues: null };
}

/**
 * `word/document.xml` out of a `.docx` (a zip), with the browser's own DecompressionStream, so no zip library is added:
 * the central directory gives the entry's offset, size and method (stored or deflated).
 */
export async function docxDocument(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const entries = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < entries; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const skip = nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    if (name === 'word/document.xml') {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.slice(start, start + size);
      if (method === 0) return new TextDecoder().decode(data);
      if (method !== 8) throw new Error('unsupported compression');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).text();
    }
    at += 46 + skip;
  }
  throw new Error('no document');
}
