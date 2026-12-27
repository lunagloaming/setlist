/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, Injectable, signal } from '@angular/core';
import { SOURCES, TARGETS, TRACK_POOL } from '../data/dummy-data';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { MusicLibrary } from './music-library';
import { colorFor, TrackFeatures } from './spotify-playlists';

@Injectable()
export class DummyLibrary extends MusicLibrary {
  private readonly all = [...TARGETS, ...SOURCES];
  private readonly byId = new Map(this.all.map(p => [p.id, p]));
  private readonly favouriteIds = signal<string[]>(TARGETS.map(p => p.id));

  readonly busy = signal(false);
  readonly progress = signal<number | null>(null);
  readonly durations = signal<ReadonlyMap<string, number>>(new Map(this.all.map(p => {
    const pool = new Map(TRACK_POOL.map(t => [t.id, t.durationSec]));
    return [p.id, p.trackIds.reduce((s, id) => s + (pool.get(id) ?? 0), 0)] as const;
  })));
  readonly targets = computed<Playlist[]>(() => this.favouriteIds().map(id => this.byId.get(id)!));
  readonly sources = computed<Playlist[]>(() => {
    const fav = new Set(this.favouriteIds());
    return this.all.filter(p => !fav.has(p.id));
  });

  readonly featuresAvailable = signal(true);
  readonly features = signal<ReadonlyMap<string, TrackFeatures>>(new Map());
  wantFeatures(): void {}
  async ensureFeatures(ids: string[]): Promise<ReadonlyMap<string, TrackFeatures>> {
    const want = new Set(ids);
    return new Map(TRACK_POOL.filter(t => want.has(t.id) && t.energy !== undefined && t.valence !== undefined)
      .map(t => [t.id, { bpm: t.bpm ?? 0, key: t.key ?? '', energy: t.energy!, valence: t.valence! }]));
  }
  async trackList(id: string): Promise<Track[]> { return (await this.getPlaylist(id)).tracks; }
  async reorderTracks(): Promise<void> { throw new Error('Editing playlists is not supported here'); }

  async trackPosition(): Promise<number> { return -1; }
  async appendTrack(): Promise<number> { throw new Error('Editing playlists is not supported here'); }
  async insertTrack(): Promise<void> { throw new Error('Editing playlists is not supported here'); }
  async removeTrack(): Promise<never> { throw new Error('Editing playlists is not supported here'); }

  async createPlaylist(name: string): Promise<Playlist> {
    const id = `new${this.all.length}`;
    const p: Playlist = { id, name, owner: 'You', color: colorFor(id), trackIds: [] };
    this.all.push(p);
    this.byId.set(id, p);
    return p;
  }

  setVisible(): void {}

  setFavourites(ids: string[]): void {
    this.favouriteIds.set(ids.filter(id => this.byId.has(id)));
  }

  async getPlaylist(id: string): Promise<PlaylistDetail> {
    const p = this.byId.get(id);
    if (!p) throw new Error(`Unknown playlist ${id}`);
    const pool = new Map(TRACK_POOL.map(t => [t.id, t]));
    const tracks = p.trackIds.map(i => pool.get(i)!);
    return { ...p, tracks, durationSec: tracks.reduce((s, t) => s + t.durationSec, 0) };
  }
}
