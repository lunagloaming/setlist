/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export interface PacerOptions {
  /** Least time between the starts of two requests (ms). */
  gapMs: number;
  /** The gap once a request has been rate-limited (ms), until reset(). */
  slowGapMs: number;
  /** Longest wait before retrying a rate-limited request (s). */
  maxWaitSec: number;
  /** Give up on a request after this many rate limits in a row. */
  maxRetries: number;
}

/**
 * What a failed request says about rate limiting: false if it wasn't rate-limited (so the error is
 * passed on), else the seconds the server asked us to wait, or undefined if it didn't say (or the
 * browser hid the header).
 */
export type RateLimitOf = (err: unknown) => number | undefined | false;

/**
 * Paces a long run of requests (one at a time, a minimum gap apart) and rides out rate limits:
 * on one, it waits as long as asked, or backs off 1, 2, 4, ... seconds (with a little jitter) when
 * not told, slows the pace for the rest of the run, and tries the same request again.
 */
export class Pacer {
  private last = -Infinity;
  private gap: number;

  constructor(
    private readonly opts: PacerOptions,
    private readonly sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {
    this.gap = opts.gapMs;
  }

  /** Start a new run at the normal pace. */
  reset(): void {
    this.gap = this.opts.gapMs;
  }

  /** Run `request`, paced and retried as above. `waiting` hears each rate-limit wait, in whole seconds. */
  async run<T>(request: () => Promise<T>, rateLimitOf: RateLimitOf, waiting?: (sec: number) => void): Promise<T> {
    for (let limited = 0; ; limited++) {
      const due = this.last + this.gap - this.now();
      if (due > 0) await this.sleep(due);
      this.last = this.now();
      try {
        return await request();
      } catch (err) {
        const asked = rateLimitOf(err);
        if (asked === false || limited >= this.opts.maxRetries) throw err;
        this.gap = this.opts.slowGapMs;
        const sec = Math.min(this.opts.maxWaitSec, asked ?? 2 ** limited * (1 + 0.25 * this.random()));
        waiting?.(Math.ceil(sec));
        await this.sleep(sec * 1000);
      }
    }
  }
}
