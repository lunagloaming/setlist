import { Component, inject, input } from '@angular/core';
import { Track } from '../models/track';
import { PlaybackState } from '../services/playback-state';
import { formatClock } from '../util/format';
import { Cover } from './cover';

@Component({
  selector: 'app-track-table',
  imports: [Cover],
  template: `
    <div class="row head">
      <span class="num">#</span><span>Title</span><span>Album</span>
      <span class="bpm">BPM</span><span>Key</span><span>Energy / valence</span><span class="dur">Duration</span>
    </div>
    <div class="body">
      @for (t of tracks(); track $index; let i = $index) {
        <div class="row" [class.playing]="state.current()?.id === t.id" (dblclick)="state.play(t, tracks())"
          (click)="state.play(t, tracks())">
          <span class="num">
            @if (state.current()?.id === t.id) { <span class="note">♪</span> } @else { {{ i + 1 }} }
          </span>
          <span class="title">
            <app-cover [color]="t.color" [src]="t.imageUrl" [size]="36" />
            <span class="tt"><span class="t1">{{ t.title }}</span><span class="t2">{{ t.artists }}</span></span>
          </span>
          <span class="album">{{ t.album }}</span>
          <span class="bpm">{{ t.bpm }}</span>
          <span>@if (t.key) { <span class="key" [style.background]="keyColor(t.key)">{{ t.key }}</span> }</span>
          <span class="bars">
            @if (t.energy !== undefined) { <i class="e" [style.width.%]="t.energy * 100"></i> }
            @if (t.valence !== undefined) { <i class="v" [style.width.%]="t.valence * 100"></i> }
          </span>
          <span class="dur">{{ clock(t.durationSec) }}</span>
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; flex: 1; }
    .row { display: grid; align-items: center; gap: 12px; padding: 0 16px; border-radius: 6px;
      grid-template-columns: 32px minmax(180px, 3fr) minmax(120px, 2.5fr) 48px 56px 100px 72px; }
    .head { font-size: 12px; color: var(--muted); height: 36px; border-bottom: 1px solid var(--line);
      margin: 0 8px; padding: 0 8px; }
    .body { overflow-y: auto; flex: 1; padding: 8px; }
    .body .row { height: 47px; cursor: default; }
    .body .row:hover { background: var(--hover); }
    .row.playing { background: var(--selected); color: var(--accent); }
    .num { text-align: center; color: var(--muted); font-size: 13px; }
    .note { color: var(--accent); }
    .title { display: flex; gap: 12px; align-items: center; min-width: 0; }
    .tt { display: flex; flex-direction: column; min-width: 0; }
    .t1, .t2, .album { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .t1 { font-size: 13px; }
    .t2 { font-size: 12px; color: var(--muted); }
    .playing .t2 { color: inherit; opacity: .8; }
    .album { font-size: 13px; color: var(--text-2); }
    .playing .album { color: inherit; }
    .bpm { text-align: right; font-size: 13px; color: var(--text-2); }
    .dur { text-align: right; font-size: 13px; color: var(--text-2); }
    .key { display: inline-block; min-width: 32px; text-align: center; border-radius: 999px; padding: 2px 6px;
      font-size: 11px; font-weight: 700; color: #111; }
    .bars { display: flex; flex-direction: column; gap: 3px; }
    .bars i { display: block; height: 4px; border-radius: 2px; background: #ff9a3c; }
    .bars i.v { background: #4f8cff; }
  `,
})
export class TrackTable {
  protected readonly state = inject(PlaybackState);
  readonly tracks = input.required<Track[]>();
  protected readonly clock = formatClock;

  /** Camelot wheel: hue by number, lighter for major (B). */
  protected keyColor(key: string): string {
    const n = parseInt(key, 10);
    const minor = key.endsWith('A');
    return `hsl(${((n - 1) * 30 + 150) % 360} ${minor ? 70 : 65}% ${minor ? 76 : 70}%)`;
  }
}
