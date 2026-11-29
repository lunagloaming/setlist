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
        <app-cover [color]="p.color" [size]="144" />
        <div class="meta">
          <h1>{{ p.name }}</h1>
          <p>{{ p.owner }} · {{ summary() }}</p>
        </div>
      </header>
      <div class="buttons">
        <button class="play" aria-label="Play" (click)="playAll()">▶</button>
        <button class="pill">Reload</button>
        <button class="pill" (click)="shuffle()">Shuffle</button>
        <button class="pill">Empty playlist…</button>
      </div>
      <app-track-table [tracks]="p.tracks" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; border-radius: 12px; overflow: hidden;
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 28%, #101018) 0, var(--panel) 340px); }
    header { display: flex; gap: 20px; align-items: flex-end; padding: 22px 20px 0; }
    h1 { margin: 0; font-size: 44px; line-height: 1.1; font-weight: 800; }
    p { margin: 8px 0 0; font-size: 13px; color: var(--text-2); }
    .meta { padding-bottom: 6px; min-width: 0; }
    .buttons { display: flex; gap: 14px; align-items: center; padding: 28px 20px 18px; }
    .play { width: 48px; height: 48px; border-radius: 50%; border: 0; background: var(--accent);
      color: #fff; font-size: 18px; cursor: pointer; }
    .pill { background: transparent; color: inherit; border: 1px solid var(--line-2); border-radius: 999px;
      padding: 8px 16px; font: inherit; font-size: 13px; cursor: pointer; }
    .pill:hover { background: var(--hover); }
  `,
})
export class PlaylistView {
  protected readonly state = inject(PlaybackState);
  protected readonly summary = computed(() => {
    const p = this.state.selected();
    return p ? `${plural(p.tracks.length, 'track')}, ${formatTotal(p.durationSec)}` : '';
  });

  protected playAll(): void {
    const t = this.state.selected()?.tracks[0];
    if (t) this.state.play(t);
  }

  protected shuffle(): void {
    const tracks = this.state.selected()?.tracks;
    if (tracks?.length) this.state.play(tracks[Math.floor(Math.random() * tracks.length)]);
  }
}
