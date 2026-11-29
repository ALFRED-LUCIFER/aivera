/**
 * A fixed-window limit per key (the caller's address): `limit` calls per `windowMs`, then refused until the window
 * ends. In memory, per app replica.
 */
// shortcut: per replica and lost on restart, so N replicas allow N times the limit, and a flood of new addresses that
// reaches `maxKeys` clears the table, resetting everyone's budget; move it to Front Door's WAF rate limit when the edge
// is set up (AIV-P5-E03, #34).
export function windowLimiter(limit: number, windowMs: number, maxKeys = 10_000) {
  const windows = new Map<string, { start: number; count: number }>();
  return (key: string, now: number): boolean => {
    const current = windows.get(key);
    if (!current || now - current.start >= windowMs) {
      // Bounded: a flood of new addresses clears the table rather than growing it.
      if (windows.size >= maxKeys) windows.clear();
      windows.set(key, { start: now, count: 1 });
      return true;
    }
    current.count += 1;
    return current.count <= limit;
  };
}
