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
}

/**
 * fetch() for requests that are safe to repeat: tries again after server errors and dropped
 * connections, and waits out rate limits. Returns the last answer, whatever its status.
 * Not for changes that would count twice (adding a track): one that got a 5xx may have worked.
 */
export async function patientFetch(url: string, init: RequestInit, p: Patience): Promise<Response> {
  for (let failed = 0, limited = 0; ;) {
    let res: Response | null = null;
    try {
      res = await fetch(url, init);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || failed >= PASSING_WAITS_MS.length) throw err;
    }
    if (res?.status === 429 && limited < p.limits) {
      const sec = retryDelaySec(res, limited++, p.baseSec ?? 1);
      if (sec > (p.maxWaitSec ?? Infinity)) return res;
      await sleep(sec * 1000, init.signal);
    } else if ((!res || isPassing(res.status)) && failed < PASSING_WAITS_MS.length) {
      await sleep(PASSING_WAITS_MS[failed++], init.signal);
    } else {
      return res!;
    }
  }
}

export class Unauthorized extends Error {}

/** For the workers: one page of a list, patiently. Throws Unauthorized when the token is refused. */
export async function fetchPage<T>(url: string, token: string, p: Patience, signal?: AbortSignal): Promise<T> {
  for (let broken = 0; ; broken++) {
    const res = await patientFetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal }, p);
    if (res.status === 401) throw new Unauthorized();
    if (!res.ok) throw new Error(`Spotify API ${res.status} for ${url}`);
    const body: unknown = await res.json();
    if (!isBrokenPage(body)) return body as T;
    if (broken >= PASSING_WAITS_MS.length) throw new Error(`Spotify sent an empty answer for ${url}`);
    await sleep(PASSING_WAITS_MS[broken], signal);
  }
}
