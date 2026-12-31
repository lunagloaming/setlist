/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { NotSignedInError, SpotifyAuth } from '../auth/spotify-auth';
import { Patience, patientFetch, wholePage } from '../util/patient-fetch';
import { RateLimitOf } from '../util/pacer';
import { AUDIO_FEATURES_URL } from './spotify-playlists';

/**
 * The one way the page itself talks to Spotify's Web API: sign-in, waiting and trying again are
 * settled here, and callers only say how patient to be. (The workers can't reach the sign-in; they
 * are handed a token, and share util/patient-fetch with this.)
 */

/** A Spotify Web API request that came back with an error status. */
export class SpotifyApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterSec?: number) {
    super(message);
  }
}

/** For the Pacer: a 429 is a rate limit, with Spotify's Retry-After when the browser let us read it. */
export const rateLimitOf: RateLimitOf = err =>
  err instanceof SpotifyApiError && err.status === 429 ? err.retryAfterSec : false;

export interface ApiRequest {
  method?: string;
  body?: unknown;
}

/**
 * Give up on a request after this long: edits wait their turn, so one that never answers (iOS can
 * leave a request hanging after a suspension) must not hold up the rest. An edit given up on may have
 * been made; the next check for changes then finds it.
 */
const TIMEOUT_MS = 20_000;

/** A single request waits out a few rate limits, if each wait is short. */
export const BRIEF: Patience = { limits: 3, maxWaitSec: 15 };
/** Rate limits are left to the caller (a Pacer, which also slows down for them). */
export const PACED: Patience = { limits: 0 };

/**
 * Send a request and return the answer, whatever its status. The sign-in is renewed when it has run
 * out, and once if Spotify refuses it (nothing was done then: safe to repeat, changes too).
 */
export async function send(url: string, { method, body }: ApiRequest, patience: Patience): Promise<Response> {
  const ask = (token: string) => patientFetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Playlists change under us (other apps, other devices): never answer from the browser's
    // HTTP cache, which would keep showing the old snapshot until its copy expired. Audio
    // features never change, so those may come from it.
    ...(!url.startsWith(AUDIO_FEATURES_URL) && { cache: 'no-store' as const }),
  }, { timeoutMs: TIMEOUT_MS, ...patience });
  const token = await SpotifyAuth.token();
  const res = await ask(token);
  return res.status === 401 ? ask(await SpotifyAuth.token(token)) : res;
}

/**
 * Send a request and return what the answer holds; an error status is thrown as SpotifyApiError.
 * Reading is tried again after server errors and dropped connections, changes aren't (see
 * Patience.repeatable). If the sign-in is over, the page goes to Spotify to sign in again.
 */
export async function request<T>(url: string, init: ApiRequest = {}, patience: Patience = BRIEF): Promise<T> {
  const reading = !init.method || init.method === 'GET';
  const ask = async (): Promise<T> => {
    let res: Response;
    try {
      res = await send(url, init, { repeatable: reading, ...patience });
    } catch (err) {
      if (err instanceof NotSignedInError) return signInAgain<T>();
      throw err;
    }
    if (res.status === 401) return signInAgain<T>(); // a brand-new token refused as well
    if (!res.ok) {
      const detail = await res.json().then(j => j?.error?.message as string | undefined, () => undefined);
      const retryAfter = Number(res.headers.get('Retry-After')); // often unreadable cross-origin
      throw new SpotifyApiError(res.status, `Spotify API ${res.status}${detail ? `: ${detail}` : ''} for ${url}`,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined);
    }
    return res.json();
  };
  return reading ? wholePage(ask, url) : ask();
}

/** The sign-in is over: start again with the PKCE flow. Never settles: the page goes to Spotify. */
export async function signInAgain<T>(): Promise<T> {
  SpotifyAuth.clear();
  await SpotifyAuth.login();
  return new Promise<T>(() => {});
}
