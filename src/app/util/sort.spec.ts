/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { pendingTrack, Track } from '../models/track';
import { sortTracks } from './sort';

const t = (id: string, extra: Partial<Track> = {}): Track =>
  ({ id, title: id, artists: '', album: '', durationSec: 100, color: '#000', ...extra });

describe('sortTracks', () => {
  const a = t('a'), b = t('b'), c = t('c'), d = t('d');
  const feats: Record<string, { valence?: number; energy?: number; bpm?: number; key?: string }> = {
    a: { valence: 0.9, energy: 0.9, bpm: 150, key: '8B' },
    b: { valence: 0.1, energy: 0.1, bpm: 90, key: '1A' },
    c: { valence: 0.5, energy: 0.5, bpm: 120, key: '12A' },
    d: {},
  };
  const values = (x: Track) => feats[x.id];
  const ids = (l: Track[]) => l.map(x => x.id).join('');

  it('keeps natural order without a sort', () => {
    expect(ids(sortTracks([a, b, c, d], null, values))).toBe('abcd');
  });
  it('orders mood by Emotionify distance, reversed when descending, unknowns last', () => {
    expect(ids(sortTracks([a, b, c, d], { key: 'mood', dir: 'asc' }, values))).toBe('bcad');
    expect(ids(sortTracks([a, b, c, d], { key: 'mood', dir: 'desc' }, values))).toBe('acbd');
  });
  it('orders keys on the Camelot wheel, A before B', () => {
    expect(ids(sortTracks([a, b, c, d], { key: 'key', dir: 'asc' }, values))).toBe('bacd'); // 1A, 8B, 12A
  });
  it('sorts numbers and keeps ties in natural order', () => {
    expect(ids(sortTracks([a, b, c, d], { key: 'bpm', dir: 'asc' }, values))).toBe('bcad');
    expect(ids(sortTracks([a, b, c], { key: 'duration', dir: 'asc' }, () => ({})))).toBe('abc');
  });
  it('sorts by date added, tracks without a date last', () => {
    const x = t('x', { addedAt: '2026-03-01T00:00:00Z' }), y = t('y', { addedAt: '2025-12-31T23:00:00Z' }), z = t('z');
    expect(ids(sortTracks([x, z, y], { key: 'added', dir: 'asc' }, () => ({})))).toBe('yxz');
    expect(ids(sortTracks([x, z, y], { key: 'added', dir: 'desc' }, () => ({})))).toBe('xyz');
  });
});

describe('sortTracks with tracks still loading', () => {
  it('sorts the loaded ones and keeps pending entries last, in their own order', () => {
    const [p1, p2] = [pendingTrack(), pendingTrack()];
    const out = sortTracks([p1, t('b'), p2, t('a')], { key: 'title', dir: 'desc' }, () => ({}));
    expect(out.map(x => x.id)).toEqual(['b', 'a', p1.id, p2.id]);
  });
});
