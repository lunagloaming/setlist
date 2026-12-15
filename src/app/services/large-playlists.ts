/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { inject, Injectable, signal } from '@angular/core';
import { MusicLibrary } from './music-library';

/** A playlist with at least this many tracks is large (see LargePlaylists). */
export const LARGE_PLAYLIST = 2000;
const INSIST_KEY = 'setlist.insist';

function load(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(INSIST_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * Work that needs every track of a playlist (a duplicate check, Emotionify) is skipped for large
 * ones: tracks are added at the end, and Emotionify isn't turned on. The user can insist, per
 * playlist (remembered); that work then runs in the background, mostly in workers.
 */
@Injectable({ providedIn: 'root' })
export class LargePlaylists {
  private readonly library = inject(MusicLibrary);
  private readonly insisted = signal<ReadonlySet<string>>(load());

  constructor() {
    addEventListener('storage', e => { if (e.key === INSIST_KEY) this.insisted.set(load()); });
  }

  /** Number of tracks, as the playlist list gives it (0 if unknown). */
  count(id: string): number {
    return [...this.library.targets(), ...this.library.sources()].find(p => p.id === id)?.trackCount ?? 0;
  }

  isLarge(id: string): boolean {
    return this.count(id) >= LARGE_PLAYLIST;
  }

  /** Whole-playlist work goes ahead: the playlist isn't large, or the user insisted. */
  allowed(id: string): boolean {
    return !this.isLarge(id) || this.insisted().has(id);
  }

  insist(id: string): void {
    const next = new Set(this.insisted()).add(id);
    this.insisted.set(next);
    try {
      localStorage.setItem(INSIST_KEY, JSON.stringify([...next]));
    } catch { /* only for this session */ }
  }
}
