/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { isPlaceholder, isPlayableId, toTracks } from './spotify-playlists';

describe('toTracks', () => {
  const song = (id: string) => ({ added_at: '2026-01-01T00:00:00Z', item: { id, name: id, duration_ms: 1000, type: 'track' } });

  it('keeps a placeholder for every entry it cannot show, so positions match Spotify', () => {
    const tracks = toTracks({
      offset: 100,
      next: null,
      items: [song('a'), null, { item: null }, { item: { id: 'e', name: 'ep', duration_ms: 1, type: 'episode' } }, song('b')],
    });
    expect(tracks.map(t => (isPlaceholder(t) ? '_' : t.id))).toEqual(['a', '_', '_', '_', 'b']);
    // Placeholder ids are unique by position in the whole playlist.
    expect(tracks[1].id).toBe('unavailable:101');
    expect(tracks[3].id).toBe('unavailable:103');
  });
});

describe('isPlayableId', () => {
  it('excludes local files and placeholders', () => {
    expect(isPlayableId('4uLU6hMCjMI75M1A2tKUQC')).toBe(true);
    expect(isPlayableId('local:My demo')).toBe(false);
    expect(isPlayableId('unavailable:3')).toBe(false);
  });
});

describe('toTracks availability', () => {
  it('marks what Spotify does not offer here, and nothing else', () => {
    const t = (id: string | null, is_playable?: boolean) => ({ item: { id, name: 'n', duration_ms: 1000, is_playable } });
    const r = toTracks({ items: [t('a', true), t('b', false), t('c'), t(null, false)], next: null, total: 4 } as never);
    expect(r.map(x => x.unavailable)).toEqual([undefined, true, undefined, undefined]);
  });
});
