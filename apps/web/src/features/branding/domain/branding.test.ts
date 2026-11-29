import { describe, expect, it } from 'vitest';
import { ACCENTS, brandingView, logoProblem } from './branding.ts';

/** The first 24 bytes of a PNG: the signature and an IHDR chunk of `width` by `height`. */
function png(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
const svg = (attributes: string) =>
  new TextEncoder().encode(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" ${attributes}></svg>`);
const GIF = new TextEncoder().encode('GIF89a\u0000\u0002\u0000\u0002');

describe('Logo rules (AIV-P2-077)', () => {
  it.each([
    ['a 512 px square PNG', png(512, 512), 'image/png', null],
    ['a 256 px square PNG', png(256, 256), 'image/png', null],
    ['a 128 px square PNG', png(128, 128), 'image/png', 'shape'],
    ['a 600 by 300 px PNG', png(600, 300), 'image/png', 'shape'],
    ['a GIF', GIF, 'image/gif', 'type'],
    ['a GIF named .png', GIF, 'image/png', 'type'],
    ['a square SVG by viewBox', svg('viewBox="0 0 24 24"'), 'image/svg+xml', null],
    ['a square SVG by width and height', svg('width="300px" height="300" viewBox="0 0 10 20"'), 'image/svg+xml', null],
    ['a wide SVG', svg('viewBox="0 0 200 100"'), 'image/svg+xml', 'shape'],
    ['an SVG with no size', svg(''), 'image/svg+xml', 'type'],
    ['a PNG declared as SVG', png(512, 512), 'image/svg+xml', 'type'],
  ] as const)('%s: %s', (_name, bytes, type, expected) => {
    expect(logoProblem(bytes, type)).toBe(expected);
  });

  it('the accent token names are the four ADR-016 accents', () => {
    expect(ACCENTS).toEqual(['teal', 'ink', 'mulberry', 'amber']);
  });

  it('the logo address carries the opaque file id only, and none when there is no logo', () => {
    const id = '0190d4a2-0000-7000-8000-000000000001';
    expect(brandingView({ name: 'Gulf Talent Partners', accent: 'teal', logoFileId: id }).logoSrc).toBe(
      `/api/branding/logo?v=${id}`,
    );
    expect(brandingView({ name: 'Gulf Talent Partners', accent: 'ink', logoFileId: null }).logoSrc).toBeNull();
  });
});
