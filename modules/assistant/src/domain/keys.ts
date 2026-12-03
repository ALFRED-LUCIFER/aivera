// Names never reach the model (ADR-006 point 7, ADR-015 point 3): each candidate on the page is a key (C1, C2, ...) in
// the question and the sources, and the answer's keys become names again only for the recruiter's screen. What this
// misses (a nickname, a misspelling) is still replaced by @credalent/ai's identifier redaction, as [PERSON].

/** A candidate on the page: their key, the person id it stands for, and their name. */
export type Keyed = { key: string; candidateId: string; name: string };

export const keyOf = (index: number) => `C${index + 1}`;

// Particles that name nobody alone ("Al" in "Sara Al Qahtani"), as in @credalent/ai's identifiers.ts.
const PARTICLES = new Set(['al', 'el', 'bin', 'bint', 'ibn', 'abu', 'de', 'da', 'di', 'van', 'von', 'le', 'la']);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (value: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, 'giu');

const partsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter((part) => part.length >= 3 && !PARTICLES.has(part.toLowerCase()))
    .map((part) => part.toLowerCase());

/**
 * `text` with each person's full name, then each name part only one person on the page has ("Sara" when one Sara is
 * there), replaced by their key. A part two people share stays, for the redaction to replace.
 */
export function toKeys(text: string, people: readonly Keyed[]): string {
  const owners = new Map<string, Set<string>>();
  for (const p of people)
    for (const part of partsOf(p.name)) owners.set(part, (owners.get(part) ?? new Set()).add(p.key));
  let out = text;
  // Longest names first, so "Sara Al Qahtani" is replaced whole before "Sara" alone.
  for (const p of people.toSorted((a, b) => b.name.length - a.name.length))
    if (p.name.trim()) out = out.replace(word(p.name.trim()), p.key);
  for (const [part, keys] of owners) if (keys.size === 1) out = out.replace(word(part), [...keys][0] ?? part);
  return out;
}

/** The model's text with each key as the person's name, for the recruiter's screen only. */
export function fromKeys(text: string, people: readonly Keyed[]): string {
  const names = new Map(people.map((p) => [p.key, p.name]));
  return text.replace(/\bC(\d{1,3})\b/g, (key) => names.get(key) ?? key);
}
