/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject } from '@angular/core';
import { PlaybackState } from '../services/playback-state';
import { formatTotal, plural } from '../util/format';
import { Cover } from './cover';
import { TrackTable } from './track-table';

@Component({
  selector: 'app-playlist-view',
  imports: [Cover, TrackTable],
  template: `
    @if (state.selected(); as p) {
      <header [style.--tint]="p.color">
        <app-cover [color]="p.color" [src]="p.largeImageUrl ?? p.imageUrl" [size]="144" />
        <div class="meta">
          <h1>{{ p.name }}</h1>
          <p>{{ p.owner }} · {{ summary() }}</p>
        </div>
      </header>
      <div class="buttons">
        <button class="play" aria-label="Play" (click)="playAll()">▶</button>
      </div>
      @if (state.loading()) { <p class="loading" role="status">Loading tracks…</p> }
      <app-track-table [tracks]="p.tracks" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; border-radius: 12px; overflow: hidden;
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 28%, #101018) 0, var(--panel) 340px); }
    header { display: flex; gap: 20px; align-items: flex-end; padding: 22px 20px 0; }
    h1 { margin: 0; font-size: 44px; line-height: 1.1; font-weight: 800; }
    p { margin: 8px 0 0; font-size: 13px; color: var(--text-2); }
    .loading { padding: 0 20px 8px; }
    .meta { padding-bottom: 6px; min-width: 0; }
    .buttons { display: flex; gap: 14px; align-items: center; padding: 28px 20px 18px; }
    .play { width: 48px; height: 48px; border-radius: 50%; border: 0; background: var(--accent);
      color: #fff; font-size: 18px; cursor: pointer; }
  `,
})
export class PlaylistView {
  protected readonly state = inject(PlaybackState);
  protected readonly summary = computed(() => {
    const p = this.state.selected();
    return p ? `${plural(p.tracks.length, 'track')}, ${formatTotal(p.durationSec)}` : '';
  });

  protected playAll(): void {
    this.state.playFirst();
  }
}
