/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Playlist } from '../models/playlist';
import { favouritePages, shortTotal, swipeStep, textColorOn } from './mobile';

describe('mobile helpers', () => {
  it('puts favourites on pages of six, numbered throughout', () => {
    const list = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` }) as Playlist);
    expect(favouritePages(list).map(page => page.map(f => f.n))).toEqual([[1, 2, 3, 4, 5, 6], [7, 8]]);
    expect(favouritePages([])).toEqual([[]]);
  });

  it('takes a long sideways movement as a swipe, and nothing else', () => {
    expect(swipeStep(-60)).toBe(1);
    expect(swipeStep(60, 10)).toBe(-1);
    expect(swipeStep(-30)).toBe(0);
    expect(swipeStep(-60, 80)).toBe(0);
  });

  it('shortens running times, and shows none when unknown', () => {
    expect(shortTotal(8100)).toBe('2h 15m');
    expect(shortTotal(780)).toBe('13m');
    expect(shortTotal(3599)).toBe('1h 0m');
    expect(shortTotal(undefined)).toBe('');
  });

  it('picks a text colour that reads on the button', () => {
    expect(textColorOn('rgb(255 200 60)')).toBe('#000');
    expect(textColorOn('rgb(20 20 30)')).toBe('#fff');
    expect(textColorOn('hsl(120 45% 38%)')).toBe('#fff');
  });
});
