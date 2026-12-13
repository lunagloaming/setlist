/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * Seconds to wait before retrying a rate-limited (429) request. Spotify's `Retry-After` header is
 * used when the browser lets us read it (cross-origin, it may not: Spotify doesn't list it in
 * Access-Control-Expose-Headers). Otherwise back off exponentially from `base`: base, 2·base,
 * 4·base, … for retry 0, 1, 2, …, with up to 25% jitter so parallel requests don't retry in step.
 */
export function retryDelaySec(res: Response, retry: number, base = 2, random = Math.random): number {
  const header = Number(res.headers.get('Retry-After'));
  if (Number.isFinite(header) && header > 0) return header;
  return base * 2 ** retry * (1 + 0.25 * random());
}
