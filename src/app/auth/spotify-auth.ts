/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { forcedLayout } from '../util/layout';
import { logEvent } from '../util/remote-log';
import { SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_URI, SPOTIFY_SCOPES } from './spotify-config';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const TOKEN_KEY = 'setlist.spotify.token';
const VERIFIER_KEY = 'setlist.spotify.pkce';
/** Treat tokens this close to expiry as already expired. */
const SKEW_MS = 60_000;
/** Only one tab renews the sign-in at a time; wait this long for another one before going ahead anyway. */
const LOCK_NAME = 'setlist.spotify.refresh';
const LOCK_WAIT_MS = 8_000;
/** Spotify not answering a renewal or a sign-in: give up (iOS can leave a request hanging after a suspension). */
const REFRESH_TIMEOUT_MS = 12_000;

interface StoredToken {
  accessToken: string;
  refreshToken?: string;
  /** epoch ms */
  expiresAt: number;
  /** Space-separated scopes the user granted; absent on tokens from before scopes were recorded. */
  scope?: string;
}

/** Whether a stored token was granted everything we now ask for. */
function hasAllScopes(t: StoredToken): boolean {
  const granted = new Set((t.scope ?? '').split(' '));
  return SPOTIFY_SCOPES.split(' ').every(s => granted.has(s));
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(bytes: number): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function load(): StoredToken | null {
  try {
    return JSON.parse(localStorage.getItem(TOKEN_KEY) ?? 'null');
  } catch {
    return null;
  }
}

function save(r: { access_token: string; refresh_token?: string; expires_in: number; scope?: string }, previous?: StoredToken): void {
  const token: StoredToken = {
    accessToken: r.access_token,
    // Refresh responses may omit a new refresh token; keep the old one.
    refreshToken: r.refresh_token ?? previous?.refreshToken,
    expiresAt: Date.now() + r.expires_in * 1000,
    scope: r.scope ?? previous?.scope,
  };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
}

async function tokenRequest(params: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SPOTIFY_CLIENT_ID, ...params }),
    signal,
  });
}

function stillValid(t: StoredToken | null): t is StoredToken {
  return !!t && t.expiresAt - SKEW_MS > Date.now();
}

export type RefreshResult = 'ok' | 'rejected' | 'network';

/** The renewal under way in this tab, shared by everyone who asks meanwhile. */
let refreshing: Promise<RefreshResult> | null = null;

/** Run `task` while no other tab runs its own (or after LOCK_WAIT_MS: a suspended tab may hold the lock). */
async function alone<T>(task: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return task();
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), LOCK_WAIT_MS);
  let started = false;
  try {
    return await navigator.locks.request(LOCK_NAME, { signal: waiting.signal }, () => {
      clearTimeout(timer);
      started = true;
      return task();
    }) as T;
  } catch (err) {
    if (started) throw err;
    return task();
  } finally {
    clearTimeout(timer);
  }
}

/** One renewal. `refused`: the access token Spotify just turned down, if that is why. */
async function renew(refused?: string): Promise<RefreshResult> {
  const t = load();
  // Renewed meanwhile, here or in another tab: use that one.
  if (stillValid(t) && t.accessToken !== refused) return 'ok';
  if (!t?.refreshToken) {
    logEvent('auth', { what: 'refresh', result: 'no refresh token' });
    return 'rejected';
  }
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), REFRESH_TIMEOUT_MS);
  try {
    const res = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refreshToken }, timeout.signal);
    // Spotify replaces the refresh token on use, so one that is refused may only have been used already.
    const now = load();
    const replaced = now?.refreshToken !== t.refreshToken;
    logEvent('auth', { what: 'refresh', status: res.status, replaced });
    if (res.ok) {
      save(await res.json(), t);
      return 'ok';
    }
    if (replaced && stillValid(now)) return 'ok';
    // Only these mean the sign-in is over. A rate limit or a server error passes: keep the sign-in.
    return res.status === 400 || res.status === 401 ? 'rejected' : 'network';
  } catch (err) {
    logEvent('auth', { what: 'refresh', error: String(err) });
    return 'network';
  } finally {
    clearTimeout(timer);
  }
}

export class OfflineError extends Error {
  constructor() {
    super('offline');
  }
}

/** There is no usable sign-in, and it can't be renewed: the user has to sign in again. */
export class NotSignedInError extends Error {
  constructor() {
    super('Not signed in to Spotify');
  }
}

/** Spotify PKCE (authorization code) flow, tokens kept in localStorage. */
export const SpotifyAuth = {
  /** The current access token if it is still valid, else null. */
  accessToken(): string | null {
    const t = load();
    return stillValid(t) ? t.accessToken : null;
  },

  /**
   * An access token to use now: the current one, or a new one if that has run out or is the one
   * Spotify `refused`. Throws NotSignedInError if the sign-in is over, and another error if Spotify
   * couldn't be reached to renew it (the sign-in may still be fine).
   */
  async token(refused?: string): Promise<string> {
    const current = this.accessToken();
    if (current && current !== refused) return current;
    const r = await this.refresh(refused);
    if (r === 'network') throw new Error('Spotify unreachable');
    const renewed = r === 'ok' ? this.accessToken() : null;
    if (!renewed) throw new NotSignedInError();
    return renewed;
  },

  clear(): void {
    localStorage.removeItem(TOKEN_KEY);
  },

  /** Send the browser to Spotify's consent page. Never resolves usefully: the page navigates away. */
  async login(): Promise<void> {
    logEvent('auth', { what: 'sent to the sign-in page' });
    const verifier = randomString(64);
    const state = randomString(16);
    // The redirect URI must match exactly, so a forced layout (?mobile, ?desktop) waits here for the return.
    sessionStorage.setItem(VERIFIER_KEY, JSON.stringify({ verifier, state, layout: forcedLayout(location.search) }));
    const challenge = b64url(new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      response_type: 'code',
      redirect_uri: SPOTIFY_REDIRECT_URI,
      scope: SPOTIFY_SCOPES,
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
    }).toString();
    location.assign(url);
  },

  /**
   * If this page load is Spotify's redirect back, exchange the code. Returns true if a token was obtained.
   * Throws OfflineError if Spotify can't be reached or has trouble: the code is spent, so trying again
   * goes by the sign-in page, which sends a user who has just approved straight back.
   */
  async handleCallback(): Promise<boolean> {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;
    const pending = JSON.parse(sessionStorage.getItem(VERIFIER_KEY) ?? 'null') as
      { verifier: string; state: string; layout?: string | null } | null;
    sessionStorage.removeItem(VERIFIER_KEY);
    history.replaceState(null, '', location.pathname + (pending?.layout ? `?${pending.layout}` : ''));
    const code = q.get('code');
    if (!code || !pending || q.get('state') !== pending.state) {
      logEvent('auth', { what: 'sign-in not completed', error: q.get('error'), pending: !!pending, stateMatches: q.get('state') === pending?.state });
      return false;
    }
    try {
      const res = await tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: SPOTIFY_REDIRECT_URI,
        code_verifier: pending.verifier,
      }, AbortSignal.timeout(REFRESH_TIMEOUT_MS));
      if (res.ok) {
        save(await res.json());
        return true;
      }
      logEvent('auth', { what: 'sign-in', status: res.status });
      if (res.status === 400 || res.status === 401) return false; // refused: sign in afresh
    } catch (err) {
      logEvent('auth', { what: 'sign-in', error: String(err) });
    }
    throw new OfflineError();
  },

  /**
   * Use the refresh token to get a new access token. 'rejected' means the sign-in is over (no usable
   * refresh token); 'network' that Spotify couldn't be reached or had trouble (the sign-in may still
   * be fine). Pass the access token Spotify `refused`, if any: otherwise one that hasn't expired is
   * taken as good. Asked several times at once, it renews once: the refresh token works only once.
   */
  refresh(refused?: string): Promise<RefreshResult> {
    refreshing ??= alone(() => renew(refused)).finally(() => (refreshing = null));
    return refreshing;
  },

  /**
   * Make sure a valid access token exists: use the stored one, finish a pending redirect,
   * or refresh. Otherwise redirect to Spotify and return false (caller must not render).
   * Throws OfflineError, keeping stored tokens, if we cannot reach Spotify.
   */
  async ensure(): Promise<boolean> {
    if (await this.handleCallback()) return true;
    // Signed in before we asked for playback permission: ask again.
    const stored = load();
    if (stored && !hasAllScopes(stored)) {
      logEvent('auth', { what: 'more permissions needed', granted: stored.scope });
      if (!navigator.onLine) throw new OfflineError();
      this.clear();
      await this.login();
      return false;
    }
    if (this.accessToken()) return true;
    const r = await this.refresh();
    if (r === 'ok') return true;
    if (r === 'network' || !navigator.onLine) throw new OfflineError();
    this.clear();
    await this.login();
    return false;
  },
};
