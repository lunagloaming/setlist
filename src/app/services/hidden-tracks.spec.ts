/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { HiddenTracks } from './hidden-tracks';

const t = (...ids: string[]) => ids.map(id => ({ id }));

describe('HiddenTracks', () => {
  beforeEach(() => localStorage.clear());

  it('hides every occurrence of a track in that playlist only', () => {
    const h = new HiddenTracks();
    h.hide('p1', 'b');
    expect(h.filter('p1', t('a', 'b', 'c', 'b'))).toEqual(t('a', 'c'));
    expect(h.filter('p2', t('a', 'b'))).toEqual(t('a', 'b'));
  });

  it('survives a reload (a new instance reads localStorage)', () => {
    new HiddenTracks().hide('p1', 'b');
    const again = new HiddenTracks();
    expect(again.has('p1', 'b')).toBe(true);
    expect(again.unhide('p1', 'b')).toBe(true);
    expect(new HiddenTracks().has('p1', 'b')).toBe(false);
  });

  it('keeps a hidden track hidden while it is absent, so a re-added copy stays hidden', () => {
    const h = new HiddenTracks();
    h.hide('p1', 'b');
    expect(h.filter('p1', t('a'))).toEqual(t('a'));
    expect(new HiddenTracks().filter('p1', t('a', 'b'))).toEqual(t('a'));
  });

  it('reset forgets one playlist only', () => {
    const h = new HiddenTracks();
    h.hide('p1', 'b');
    h.hide('p2', 'b');
    h.reset('p1');
    const again = new HiddenTracks();
    expect(again.filter('p1', t('a', 'b'))).toEqual(t('a', 'b'));
    expect(again.has('p2', 'b')).toBe(true);
  });

  it('ignores corrupt storage', () => {
    localStorage.setItem('setlist.hidden', '{"p1": "nope", "p2": ["x", 3]');
    expect(new HiddenTracks().filter('p1', t('a'))).toEqual(t('a'));
    localStorage.setItem('setlist.hidden', '{"p1": "nope", "p2": ["x", 3]}');
    const h = new HiddenTracks();
    expect(h.has('p2', 'x')).toBe(true);
    expect(h.filter('p1', t('a'))).toEqual(t('a'));
  });
});
