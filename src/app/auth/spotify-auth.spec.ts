/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { SpotifyAuth } from './spotify-auth';

describe('SpotifyAuth.handleCallback', () => {
  const realFetch = globalThis.fetch;
  const path = location.pathname;
  beforeEach(() => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }))) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', path);
  });

  const comeBack = (layout: string | null) => {
    sessionStorage.setItem('setlist.spotify.pkce', JSON.stringify({ verifier: 'v', state: 's', layout }));
    history.replaceState(null, '', `${path}?code=c&state=s`);
    return SpotifyAuth.handleCallback();
  };

  it('puts back a layout forced in the address before signing in', async () => {
    expect(await comeBack('mobile')).toBe(true);
    expect(location.search).toBe('?mobile');
  });

  it('otherwise leaves a clean address', async () => {
    expect(await comeBack(null)).toBe(true);
    expect(location.search).toBe('');
  });
});
