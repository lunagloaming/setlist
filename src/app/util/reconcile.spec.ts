/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { pendingTrack, Track } from '../models/track';
import { reconcile } from './reconcile';

const track = (id: string, addedAt = '2026-01-01'): Track =>
  ({ id, title: id, artists: '', album: '', durationSec: 100, color: '#000', addedAt });

describe('reconcile', () => {
  it('keeps every track we held as the same object, and takes new ones as they come', () => {
    const [a, b, c] = [track('a'), track('b'), track('c')];
    const x = track('x');
    const r = reconcile([a, b, c], [track('a'), x, track('b'), track('c')]);
    expect(r[0]).toBe(a);
    expect(r[1]).toBe(x);
    expect(r[2]).toBe(b);
    expect(r[3]).toBe(c);
  });

  it('follows a move, and tells copies of a track apart', () => {
    const [a1, b, a2] = [track('a'), track('b'), track('a')];
    const r = reconcile([a1, b, a2], [track('b'), track('a'), track('a')]);
    expect(r[0]).toBe(b);
    expect(r[1]).toBe(a1);
    expect(r[2]).toBe(a2);
  });

  it('notices a track that has become available or unavailable', () => {
    const a = track('a'), b: Track = { ...track('b'), unavailable: true };
    const r = reconcile([a, b], [{ ...track('a'), unavailable: true }, track('b')]);
    expect(r.map(t => t.unavailable)).toEqual([true, undefined]);
  });

  it('dates a re-added track anew', () => {
    const b = track('b');
    const r = reconcile([track('a'), b], [track('b', '2026-12-15')]);
    expect(r[0]).not.toBe(b);
    expect(r[0]).toEqual({ ...b, addedAt: '2026-12-15' });
  });

  it('keeps pages not refetched pending, whatever we held there before', () => {
    const p = pendingTrack();
    const r = reconcile([track('a'), track('b')], [p, track('b')]);
    expect(r[0]).toBe(p);
    expect(r[1].id).toBe('b');
  });
});
