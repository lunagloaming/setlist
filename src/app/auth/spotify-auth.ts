/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { forcedLayout } from '../util/layout';
import { SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_URI, SPOTIFY_SCOPES } from './spotify-config';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const TOKEN_KEY = 'setlist.spotify.token';
const VERIFIER_KEY = 'setlist.spotify.pkce';
/** Treat tokens this close to expiry as already expired. */
const SKEW_MS = 60_000;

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

async function tokenRequest(params: Record<string, string>): Promise<Response> {
  return fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SPOTIFY_CLIENT_ID, ...params }),
  });
}

export class OfflineError extends Error {
  constructor() {
    super('offline');
  }
}

/** Spotify PKCE (authorization code) flow, tokens kept in localStorage. */
export const SpotifyAuth = {
  /** The current access token if it is still valid, else null. */
  accessToken(): string | null {
    const t = load();
    return t && t.expiresAt - SKEW_MS > Date.now() ? t.accessToken : null;
  },

  clear(): void {
    localStorage.removeItem(TOKEN_KEY);
  },

  /** Send the browser to Spotify's consent page. Never resolves usefully: the page navigates away. */
  async login(): Promise<void> {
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

  /** If this page load is Spotify's redirect back, exchange the code. Returns true if a token was obtained. */
  async handleCallback(): Promise<boolean> {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return false;
    const pending = JSON.parse(sessionStorage.getItem(VERIFIER_KEY) ?? 'null') as
      { verifier: string; state: string; layout?: string | null } | null;
    sessionStorage.removeItem(VERIFIER_KEY);
    history.replaceState(null, '', location.pathname + (pending?.layout ? `?${pending.layout}` : ''));
    const code = q.get('code');
    if (!code || !pending || q.get('state') !== pending.state) return false;
    const res = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      code_verifier: pending.verifier,
    });
    if (!res.ok) return false;
    save(await res.json());
    return true;
  },

  /**
   * Use the refresh token to get a new access token. 'rejected' means there is no usable
   * refresh token; 'network' means we couldn't reach Spotify (the refresh token may still be fine).
   */
  async refresh(): Promise<'ok' | 'rejected' | 'network'> {
    const t = load();
    if (!t?.refreshToken) return 'rejected';
    try {
      const res = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refreshToken });
      if (!res.ok) return 'rejected';
      save(await res.json(), t);
      return 'ok';
    } catch {
      return 'network';
    }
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
