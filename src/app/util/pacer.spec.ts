/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Pacer, PacerOptions } from './pacer';

const OPTS: PacerOptions = { gapMs: 250, slowGapMs: 1000, maxWaitSec: 60, maxRetries: 6 };

/** A rate-limit error carrying the server's Retry-After (seconds), if any. */
class Limited extends Error {
  constructor(readonly retryAfter?: number) { super('429'); }
}
const rateLimitOf = (err: unknown) => (err instanceof Limited ? err.retryAfter : false);

/** A pacer on a fake clock: sleeping just moves time on, and every sleep is recorded. */
function fakePacer(opts = OPTS) {
  let now = 0;
  const sleeps: number[] = [];
  const pacer = new Pacer(opts, async ms => { sleeps.push(ms); now += ms; }, () => now, () => 0);
  return { pacer, sleeps, tick: (ms: number) => (now += ms) };
}

/** A request that fails with these errors in turn, then succeeds; counts its calls. */
function flaky(...errors: Error[]) {
  const calls = { n: 0 };
  return { calls, request: async () => { calls.n++; const e = errors.shift(); if (e) throw e; return 'ok'; } };
}

describe('Pacer', () => {
  it('keeps requests at least the gap apart', async () => {
    const { pacer, sleeps, tick } = fakePacer();
    await pacer.run(async () => 1, rateLimitOf);
    tick(100);
    await pacer.run(async () => 2, rateLimitOf);
    expect(sleeps).toEqual([150]);
  });

  it('waits as long as Retry-After asks, then retries the same request', async () => {
    const { pacer, sleeps } = fakePacer();
    const { request, calls } = flaky(new Limited(3));
    const waits: number[] = [];
    await expect(pacer.run(request, rateLimitOf, s => waits.push(s))).resolves.toBe('ok');
    expect(calls.n).toBe(2);
    expect(waits).toEqual([3]);
    expect(sleeps[0]).toBe(3000);
  });

  it('backs off 1, 2, 4 s when not told how long, capped at the maximum', async () => {
    const { pacer } = fakePacer({ ...OPTS, maxWaitSec: 3 });
    const { request } = flaky(new Limited(), new Limited(), new Limited());
    const waits: number[] = [];
    await pacer.run(request, rateLimitOf, s => waits.push(s));
    expect(waits).toEqual([1, 2, 3]);
  });

  it('slows to the slow gap after a rate limit, until reset', async () => {
    const { pacer, sleeps } = fakePacer();
    await pacer.run(flaky(new Limited(1)).request, rateLimitOf);
    sleeps.length = 0;
    await pacer.run(async () => 'next', rateLimitOf);
    expect(sleeps).toEqual([1000]);
    pacer.reset();
    sleeps.length = 0;
    await pacer.run(async () => 'after reset', rateLimitOf);
    expect(sleeps).toEqual([250]);
  });

  it('gives up after the maximum rate limits in a row, passing the error on', async () => {
    const { pacer } = fakePacer({ ...OPTS, maxRetries: 2 });
    const { request, calls } = flaky(new Limited(1), new Limited(1), new Limited(1), new Limited(1));
    await expect(pacer.run(request, rateLimitOf)).rejects.toBeInstanceOf(Limited);
    expect(calls.n).toBe(3); // the first try and two retries
  });

  it('passes other errors straight on, without retrying', async () => {
    const { pacer } = fakePacer();
    const { request, calls } = flaky(new Error('403'));
    await expect(pacer.run(request, rateLimitOf)).rejects.toThrow('403');
    expect(calls.n).toBe(1);
  });
});
