import { TRANSCRIPT_MAX_BYTES, vttToText, type SummaryErrorKey } from '../domain/summary.ts';

/**
 * A transcript file read in the browser (AIV-P2-097): its text, a WebVTT file as speaker text. Nothing of the file, its
 * name included, leaves the browser. A file over `TRANSCRIPT_MAX_BYTES` is not read; the text's own bound is checked after.
 */
export async function readTranscript(file: File): Promise<{ text: string } | { error: SummaryErrorKey }> {
  if (file.size > TRANSCRIPT_MAX_BYTES) return { error: 'summary_too_long' };
  const read = await file.text().catch(() => null);
  if (read === null) return { error: 'failed' };
  return { text: /\.vtt$/i.test(file.name) || read.startsWith('WEBVTT') ? vttToText(read) : read };
}
