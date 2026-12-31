/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { retryDelaySec } from './retry';

/** Waits before trying again after a server error or a dropped connection. */
export const PASSING_WAITS_MS = [500, 1500, 4000];

/** An error on Spotify's side that usually passes by itself. */
export function isPassing(status: number): boolean {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

/** Spotify now and then answers a page of a list with no list in it; asked again, it is there. */
export function isBrokenPage(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'items' in body && body.items === null;
}

const sleep = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
});

export interface Patience {
  /** Rate limits (429) to wait out before returning one; 0 to leave them to the caller. */
  limits: number;
  /** Return a 429 at once if Spotify asks for a longer wait than this. */
  maxWaitSec?: number;
  /** The first wait when Spotify doesn't say how long (then twice that, ...). */
  baseSec?: number;
  /** Give up on each try after this long without an answer (iOS can leave a request hanging after a suspension). */
  timeoutMs?: number;
  /**
   * False for a change that would count twice (adding a track): one that got a server error or no answer
   * may have been made all the same, so it isn't repeated. After a rate limit it is: nothing was done.
   */
  repeatable?: boolean;
  /** Asked before each further try: true if the answer no longer matters, so there is no point in one. */
  stop?: () => boolean;
}

/** fetch(), failing with a TimeoutError if the answer, body included, isn't in within `ms`. */
async function fetchWithin(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const passOn = () => ctrl.abort(init.signal?.reason);
  if (init.signal?.aborted) passOn(); else init.signal?.addEventListener('abort', passOn, { once: true });
  // Left running once the headers are in, as the body can hang too; if that is in, it does nothing.
  const timer = setTimeout(() => {
    init.signal?.removeEventListener('abort', passOn);
    ctrl.abort(new DOMException('Spotify did not answer', 'TimeoutError'));
  }, ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (err) {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', passOn);
    throw err;
  }
}

/**
 * fetch() that tries again after server errors and dropped connections (unless not `repeatable`), and
 * waits out rate limits. Returns the last answer, whatever its status.
 */
export async function patientFetch(url: string, init: RequestInit, p: Patience): Promise<Response> {
  const tries = p.repeatable === false ? 0 : PASSING_WAITS_MS.length;
  for (let failed = 0, limited = 0; ;) {
    let res: Response | null = null;
    let error: unknown;
    try {
      res = await (p.timeoutMs ? fetchWithin(url, init, p.timeoutMs) : fetch(url, init));
    } catch (err) {
      error = err;
      if ((err as Error)?.name === 'AbortError' || failed >= tries) throw err;
    }
    if (res?.status === 429 && limited < p.limits) {
      const sec = retryDelaySec(res, limited++, p.baseSec ?? 1);
      if (sec > (p.maxWaitSec ?? Infinity)) return res;
      await sleep(sec * 1000, init.signal);
    } else if ((!res || isPassing(res.status)) && failed < tries) {
      await sleep(PASSING_WAITS_MS[failed++], init.signal);
    } else {
      return res!;
    }
    if (p.stop?.()) {
      if (res) return res;
      throw error;
    }
  }
}

/** What `ask` brings, asked again while it is a page without its list. */
export async function wholePage<T>(ask: () => Promise<T>, url: string, signal?: AbortSignal): Promise<T> {
  for (let broken = 0; ; broken++) {
    const body = await ask();
    if (!isBrokenPage(body)) return body;
    if (broken >= PASSING_WAITS_MS.length) throw new Error(`Spotify sent an empty answer for ${url}`);
    await sleep(PASSING_WAITS_MS[broken], signal);
  }
}

export class Unauthorized extends Error {}

/** For the workers: one page of a list, patiently. Throws Unauthorized when the token is refused. */
export async function fetchPage<T>(url: string, token: string, p: Patience, signal?: AbortSignal): Promise<T> {
  return wholePage(async () => {
    const res = await patientFetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal }, p);
    if (res.status === 401) throw new Unauthorized();
    if (!res.ok) throw new Error(`Spotify API ${res.status} for ${url}`);
    return await res.json() as T;
  }, url, signal);
}
