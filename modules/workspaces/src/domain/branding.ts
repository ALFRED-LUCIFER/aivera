// Workspace branding (AIV-P2-077, ADR-016): the name, the logo's file id and one of four accent tokens. Pure: no I/O.
import { z } from 'zod';
import { SettingsError } from './settings.ts';

/** The accent tokens' names (`--accent-<name>` in @credalent/tokens, each tested for contrast); never a hex value. */
export const ACCENTS = ['teal', 'ink', 'mulberry', 'amber'] as const;
export type Accent = (typeof ACCENTS)[number];
/** What a workspace that saved no branding shows: ELayout's ink tile. */
export const DEFAULT_ACCENT: Accent = 'ink';

export const brandingSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, { error: 'Enter the workspace name.' })
    .max(100, { error: 'Use at most 100 characters.' }),
  accent: z.enum(ACCENTS, { error: 'Choose one of the four accents.' }),
  logoFileId: z.uuid().nullable(),
});
export type Branding = z.infer<typeof brandingSchema>;

/** The input, validated; throws `SettingsError` with the first reason. */
export function parseBranding(input: unknown): Branding {
  const result = brandingSchema.safeParse(input);
  if (!result.success) throw new SettingsError(result.error.issues[0]?.message ?? 'Invalid branding');
  return result.data;
}
