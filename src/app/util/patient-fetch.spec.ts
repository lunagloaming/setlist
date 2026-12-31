/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { fetchPage, patientFetch, Unauthorized } from './patient-fetch';

describe('patient fetch', () => {
  let answers: (number | Error | object)[];
  let asked: number;
  beforeEach(() => {
    vi.useFakeTimers();
    asked = 0;
    vi.stubGlobal('fetch', async () => {
      const a = answers[Math.min(asked++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return typeof a === 'number' ? new Response('{}', { status: a }) : new Response(JSON.stringify(a));
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const run = async <T>(p: Promise<T>) => {
    const settled = p.then(v => ({ v, e: undefined }), e => ({ v: undefined, e }));
    await vi.advanceTimersByTimeAsync(60_000);
    return settled;
  };

  it('rides out server errors, dropped connections and rate limits', async () => {
    answers = [502, new TypeError('Load failed'), 429, 200];
    expect((await run(patientFetch('u', {}, { limits: 3 }))).v?.status).toBe(200);
    expect(asked).toBe(4);
  });

  it('gives up in the end, and does not repeat what is final', async () => {
    answers = [503];
    expect((await run(patientFetch('u', {}, { limits: 3 }))).v?.status).toBe(503);
    expect(asked).toBe(4);
    asked = 0;
    answers = [403];
    await run(patientFetch('u', {}, { limits: 3 }));
    expect(asked).toBe(1);
  });

  it('asks again for a page that came without its list', async () => {
    answers = [{ items: null }, { items: [], next: null }];
    expect((await run(fetchPage('u', 't', { limits: 1 }))).v).toEqual({ items: [], next: null });
    answers = [401];
    expect((await run(fetchPage('u', 't', { limits: 1 }))).e).toBeInstanceOf(Unauthorized);
  });

  it('stops waiting when aborted', async () => {
    answers = [502];
    const stop = new AbortController();
    const p = patientFetch('u', { signal: stop.signal }, { limits: 0 }).catch(e => e.name);
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    expect(await p).toBe('AbortError');
    expect(asked).toBe(1);
  });

  it('gives up on a try that gets no answer, and tries again', async () => {
    let tries = 0;
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => (tries++ ? Promise.resolve(new Response('{}'))
      : new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))));
    expect((await run(patientFetch('u', {}, { limits: 0, timeoutMs: 8000 }))).v?.status).toBe(200);
    expect(tries).toBe(2);
  });

  it('does not try again once the answer no longer matters', async () => {
    answers = [502];
    expect((await run(patientFetch('u', {}, { limits: 0, stop: () => true }))).v?.status).toBe(502);
    answers = [new TypeError('Load failed')];
    expect((await run(patientFetch('u', {}, { limits: 0, stop: () => true }))).e).toBeInstanceOf(TypeError);
    expect(asked).toBe(2);
  });
});
