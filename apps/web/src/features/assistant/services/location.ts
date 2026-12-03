/** The candidate page's `?job=` (AIV-P1-043), read when the drawer asks: the shell renders above the page's params. */
export const jobParam = (): string | null => new URLSearchParams(window.location.search).get('job');
