// Workspace branding (AIV-P2-077, ADR-016). Pure: no React, no I/O (ADR-003). The accents and the stored shape are the
// workspaces module's; the logo rules here run in the browser before the upload and on the server before the save.
import { ACCENTS, DEFAULT_ACCENT, type Accent, type Branding } from '@credalent/workspaces';
import type { DirectUpload } from '@/features/files';

export { ACCENTS, DEFAULT_ACCENT };
export type { Accent, Branding };

/** The smallest side of a raster logo, in pixels (the Settings artboard: "Square, at least 256 px."). */
export const MIN_LOGO_PX = 256;

/** Why a logo is refused, a key under `branding.logo`: `type` "Use a PNG or SVG file.", `shape` "Use a square logo…". */
export type LogoProblem = 'type' | 'shape';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's width and height from its IHDR chunk, or null when the bytes are not a PNG. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];
const length = (value: string | undefined) =>
  value && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? Number.parseFloat(value) : null;

/** An SVG's width and height: its `width` and `height` in px when both are given, else its `viewBox`; null if neither. */
function svgSize(bytes: Uint8Array): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(new TextDecoder().decode(bytes))?.[0];
  if (!tag) return null;
  const [width, height] = [length(attribute(tag, 'width')), length(attribute(tag, 'height'))];
  if (width && height) return { width, height };
  const box = attribute(tag, 'viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  return box?.length === 4 && box.every(Number.isFinite) ? { width: box[2] ?? 0, height: box[3] ?? 0 } : null;
}

/**
 * Null when the bytes are a logo Credalent takes: a square PNG of at least 256 px, or a square SVG (a vector has no
 * pixel minimum, ADR-016 point 2). `contentType` is the declared one; the bytes must agree with it.
 */
export function logoProblem(bytes: Uint8Array, contentType: string): LogoProblem | null {
  const size = contentType === 'image/png' ? pngSize(bytes) : contentType === 'image/svg+xml' ? svgSize(bytes) : null;
  if (!size) return 'type';
  const square = size.width > 0 && Math.abs(size.width - size.height) < 0.5;
  return square && (contentType !== 'image/png' || size.width >= MIN_LOGO_PX) ? null : 'shape';
}

/** The same-origin address of the workspace's logo; `v` changes with the file, so a new logo is never a cached old one. */
export const logoSrc = (logoFileId: string | null) => (logoFileId ? `/api/branding/logo?v=${logoFileId}` : null);

/** What the decision pack and the preview draw (ADR-016): the name, the logo's address and the accent. */
export type BrandingView = { name: string; logoSrc: string | null; accent: Accent };
export const brandingView = (b: Branding): BrandingView => ({
  name: b.name,
  logoSrc: logoSrc(b.logoFileId),
  accent: b.accent,
});

export type BrandingStatus = 'idle' | 'saving' | 'saved' | 'failed';

export type BrandingSectionView = {
  name: string;
  accent: Accent;
  /** The logo to draw: the file just chosen, else the saved one; null shows the initials. */
  logoSrc: string | null;
  upload: DirectUpload;
  accept: string;
  /** The logo rules' refusal, or the server's on save. */
  logoError: LogoProblem | null;
  nameMissing: boolean;
  status: BrandingStatus;
  onName(name: string): void;
  onAccent(accent: Accent): void;
  onLogo(file: File): void;
  onSave(): Promise<void>;
};
