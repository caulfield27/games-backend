// Sliding-window rate limiter kept in process memory (no extra dependencies).
// Limits are per key (user id + action). Note: with several server instances
// each one counts separately; a shared store (e.g. Redis) would be needed then.

interface Window {
  limit: number;
  ms: number;
}

const hits = new Map<string, number[]>();

/**
 * Registers a hit for `key` if every window still has room.
 * Returns 0 when allowed, otherwise seconds until the next hit is allowed.
 */
export function takeRateLimit(key: string, windows: Window[]): number {
  const now = Date.now();
  const longest = Math.max(...windows.map((w) => w.ms));
  const recent = (hits.get(key) ?? []).filter((t) => now - t < longest);

  for (const { limit, ms } of windows) {
    const inWindow = recent.filter((t) => now - t < ms);
    if (inWindow.length >= limit) {
      hits.set(key, recent);
      return Math.max(1, Math.ceil((inWindow[0] + ms - now) / 1000));
    }
  }

  recent.push(now);
  hits.set(key, recent);
  return 0;
}
