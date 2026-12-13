/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Track } from '../models/track';
import { emotionifyOrder, insertionIndex, reorderMoves } from './emotionify';

/** A track whose energy = valence = d/√2, so its Emotionify distance is d (or none). */
const t = (id: string, d?: number): Track => ({
  id, title: id, artists: '', album: '', durationSec: 1, color: '#000',
  ...(d !== undefined && { energy: d / Math.SQRT2, valence: d / Math.SQRT2 }),
});
const values = (x: Track) => ({ energy: x.energy, valence: x.valence });

/** Apply moves the way Spotify does: insert_before counts positions before the move. */
function apply<T>(list: T[], moves: { rangeStart: number; insertBefore: number }[]): T[] {
  const a = [...list];
  for (const m of moves) {
    const [x] = a.splice(m.rangeStart, 1);
    a.splice(m.insertBefore > m.rangeStart ? m.insertBefore - 1 : m.insertBefore, 0, x);
  }
  return a;
}

describe('emotionifyOrder', () => {
  const list = [t('c', 0.9), t('x'), t('a', 0.1), t('b', 0.5), t('a2', 0.1)];
  it('sorts by distance, stable, unknown last', () => {
    expect(emotionifyOrder(list, values, 'asc').map(i => list[i].id)).toEqual(['a', 'a2', 'b', 'c', 'x']);
  });
  it('reverses, unknown still last', () => {
    expect(emotionifyOrder(list, values, 'desc').map(i => list[i].id)).toEqual(['c', 'b', 'a2', 'a', 'x']);
  });
});

describe('insertionIndex', () => {
  const asc = [t('a', 0.1), t('b', 0.5), t('x'), t('c', 0.9)];
  it('goes just after the last track that belongs before it', () => {
    expect(insertionIndex(asc, values, t('n', 0.6), 'asc')).toBe(2);
    expect(insertionIndex(asc, values, t('n', 0.05), 'asc')).toBe(0);
    expect(insertionIndex(asc, values, t('n', 0.5), 'asc')).toBe(2); // after equals
  });
  it('goes after the last known track when it is the largest', () => {
    expect(insertionIndex([t('a', 0.1), t('x')], values, t('n', 0.9), 'asc')).toBe(1);
  });
  it('goes at the end without features', () => {
    expect(insertionIndex(asc, values, t('n'), 'asc')).toBe(4);
  });
  it('works in reverse', () => {
    const desc = [t('c', 0.9), t('b', 0.5), t('a', 0.1)];
    expect(insertionIndex(desc, values, t('n', 0.6), 'desc')).toBe(1);
    expect(insertionIndex(desc, values, t('n', 0.01), 'desc')).toBe(3);
  });
});

describe('reorderMoves', () => {
  it('does nothing when already in order', () => {
    expect(reorderMoves([0, 1, 2, 3])).toEqual([]);
  });
  it('moves only what is out of place', () => {
    expect(reorderMoves([1, 2, 3, 0]).length).toBe(1);
  });
  it('sorts random lists', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 200; round++) {
      const n = Math.floor(rand() * 40);
      const list = Array.from({ length: n }, (_, i) => i);
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
      // order[k] = current index of value k
      const order = Array.from({ length: n }, (_, k) => list.indexOf(k));
      const moves = reorderMoves(order);
      expect(apply(list, moves)).toEqual(Array.from({ length: n }, (_, i) => i));
      for (const m of moves) expect(m.insertBefore).not.toBe(m.rangeStart);
    }
  });
});
