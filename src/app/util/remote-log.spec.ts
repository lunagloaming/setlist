/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { logUrl, redact, route } from './remote-log';

describe('remote log', () => {
  it('keeps sign-in secrets out', () => {
    expect(redact('Authorization: Bearer BQD-ab_c.12~x failed')).toBe('Authorization: Bearer … failed');
    expect(redact('{"access_token":"BQDabc","refresh_token": "AQxyz-1","expires_in":3600}'))
      .toBe('{"access_token":"…","refresh_token": "…","expires_in":3600}');
    expect(logUrl('https://example.org/?code=AQabc-1&state=xyz')).toBe('https://example.org/?code=…&state=…');
  });

  it("keeps Spotify's reasons readable", () => {
    const body = '{"error":"invalid_grant","error_description":"Refresh token revoked"}';
    expect(redact(body)).toBe(body);
    const api = '{"error":{"status":502,"message":"Bad gateway."}}';
    expect(redact(api)).toBe(api);
  });

  it('shortens id lists and long text', () => {
    expect(logUrl('https://api.spotify.com/v1/audio-features?ids=a,b,c')).toBe('https://api.spotify.com/v1/audio-features?ids=(3)');
    expect(redact('x'.repeat(5000)).length).toBe(1000);
  });

  it('counts requests by kind', () => {
    expect(route('GET', 'https://api.spotify.com/v1/playlists/37i9dQ/items?limit=100')).toBe('GET /v1/playlists/:id/items');
  });
});
