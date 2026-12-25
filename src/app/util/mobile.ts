/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Playlist } from '../models/playlist';

/** The mobile player shows its favourite buttons this many to a page. */
export const FAVOURITES_PER_PAGE = 6;
/** How far a finger must travel sideways (px) to turn a page, or change the track on the cover. */
export const SWIPE_PX = 40;
/** A press that moves further than this (px) is a drag or a swipe, not a press. */
export const DRAG_PX = 10;

/** The favourites in pages of buttons, each with its number (1-based); always at least one page. */
export function favouritePages(favourites: Playlist[]): { n: number; p: Playlist }[][] {
  const all = favourites.map((p, i) => ({ n: i + 1, p }));
  const pages = [];
  for (let i = 0; i < all.length; i += FAVOURITES_PER_PAGE) pages.push(all.slice(i, i + FAVOURITES_PER_PAGE));
  return pages.length ? pages : [[]];
}

/** Which way a finger swiped: 1 leftwards (on to the next), -1 rightwards (back), 0 if it was no swipe. */
export function swipeStep(dx: number, dy = 0): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

export function trackCount(p: Playlist): number {
  return p.trackCount ?? p.trackIds.length;
}

/** A running time short enough for a button's corner: 8100 -> "2h 15m", 780 -> "13m"; '' when unknown. */
export function shortTotal(sec: number | undefined): string {
  if (!sec) return '';
  const min = Math.round(sec / 60);
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** Black or white text, whichever reads better on this colour (rgb() as CoverColors gives it; else white). */
export function textColorOn(color: string): string {
  const [r, g, b] = /^rgb/.test(color) ? (color.match(/[\d.]+/g) ?? []).map(Number) : [0, 0, 0];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000' : '#fff';
}
