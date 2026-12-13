/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, untracked, viewChild } from '@angular/core';
import { Track } from '../models/track';
import { MusicLibrary } from '../services/music-library';
import { PlaybackState } from '../services/playback-state';
import { formatClock } from '../util/format';
import { SortKey, sortTracks } from '../util/sort';
import { Cover } from './cover';
import { InView } from './in-view';

/** Height of a track row in pixels (kept in step with the stylesheet below). */
const ROW_HEIGHT = 47;
/** A track that starts playing is scrolled to this row on screen (0-based: the 4th). */
const PLAYING_ROW = 3;

@Component({
  selector: 'app-track-table',
  imports: [Cover, InView],
  template: `
    <div class="row head">
      <span class="num">#</span>
      <button class="h" (click)="state.cycleSort('title')" [attr.aria-sort]="aria('title')">Title{{ arrow('title') }}</button>
      <button class="h" (click)="state.cycleSort('album')" [attr.aria-sort]="aria('album')">Album{{ arrow('album') }}</button>
      <button class="h bpm" (click)="state.cycleSort('bpm')" [attr.aria-sort]="aria('bpm')">BPM{{ arrow('bpm') }}</button>
      <button class="h" (click)="state.cycleSort('key')" [attr.aria-sort]="aria('key')">Key{{ arrow('key') }}</button>
      <button class="h" title="Emotionify order (distance from origin on valence and energy)"
        (click)="state.cycleSort('mood')" [attr.aria-sort]="aria('mood')">Energy / valence{{ arrow('mood') }}</button>
      <button class="h dur" (click)="state.cycleSort('duration')" [attr.aria-sort]="aria('duration')">Duration{{ arrow('duration') }}</button>
    </div>
    <div class="body" #body>
      @for (t of sorted(); track $index; let i = $index) {
        @let f = library.features().get(t.id);
        @let bpm = f?.bpm ?? t.bpm;
        @let key = f?.key ?? t.key;
        @let energy = f?.energy ?? t.energy;
        @let valence = f?.valence ?? t.valence;
        <div class="row" [class.playing]="state.current()?.id === t.id" [class.hidden]="state.hiddenIds().has(t.id)"
          [attr.title]="state.hiddenIds().has(t.id) ? 'Hidden: moved out of a playlist you can’t edit' : null"
          (click)="state.playClicked(t, sorted())"
          appInView (inViewChange)="seen(i, $event)">
          <span class="num">
            @if (state.current()?.id === t.id) { <span class="note">♪</span> } @else { {{ i + 1 }} }
          </span>
          <span class="title">
            <app-cover [color]="t.color" [src]="t.imageUrl" [size]="36" />
            <span class="tt"><span class="t1">{{ t.title }}</span><span class="t2">{{ t.artists }}</span></span>
          </span>
          <span class="album">{{ t.album }}</span>
          <span class="bpm">{{ bpm }}</span>
          <span>@if (key) { <span class="key" [style.background]="keyColor(key)">{{ key }}</span> }</span>
          <span class="bars">
            @if (energy !== undefined) { <i class="e" [style.width.%]="energy * 100"></i> }
            @if (valence !== undefined) { <i class="v" [style.width.%]="valence * 100"></i> }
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
    .h { background: none; border: 0; padding: 0; margin: 0; font: inherit; color: inherit; text-align: left;
      cursor: pointer; white-space: nowrap; }
    .h:hover { color: var(--text); }
    .h.bpm, .h.dur { text-align: right; }
    .head { font-size: 12px; color: var(--muted); height: 36px; border-bottom: 1px solid var(--line);
      margin: 0 8px; padding: 0 8px; }
    .body { overflow-y: auto; flex: 1; padding: 8px; }
    .body .row { height: 47px; cursor: default; }
    .body .row:hover { background: var(--hover); }
    .row.playing { background: var(--selected); color: var(--accent); }
    .row.hidden { opacity: .5; }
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
  protected readonly library = inject(MusicLibrary);
  readonly tracks = input.required<Track[]>();
  protected readonly clock = formatClock;

  /** Indexes of the rows currently on screen (rows are reused as the track list changes). */
  private readonly onScreen = new Set<number>();
  private reportTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
  private readonly injector = inject(Injector);

  /** The tracks in displayed order: the playlist's own order, or sorted by a column. */
  protected readonly sorted = computed(() => {
    const feats = this.library.features();
    return sortTracks(this.tracks(), this.state.sort(), t => {
      const f = feats.get(t.id);
      return { bpm: f?.bpm ?? t.bpm, key: f?.key ?? t.key, energy: f?.energy ?? t.energy, valence: f?.valence ?? t.valence };
    });
  });

  constructor() {
    // A new track list or sort needs its features asked for even before any row reports visibility.
    effect(() => {
      this.tracks();
      this.state.sort();
      this.scheduleReport();
    });
    // The player follows what is displayed (see PlaybackState.setDisplayed).
    effect(() => this.state.setDisplayed(this.state.selected()?.id ?? null, this.sorted()));
    // A track that starts playing is brought to the 4th row on screen (the browser stops at the list's ends).
    // Once per track: if its playlist is still loading (as after a refresh), as soon as it shows up.
    const playingId = computed(() => this.state.current()?.id);
    let scrolledTo: string | undefined;
    effect(() => {
      const id = playingId();
      if (!id || id === scrolledTo) return;
      const i = this.sorted().findIndex(t => t.id === id);
      if (i < 0) return;
      scrolledTo = id;
      afterNextRender(() => {
        this.body().nativeElement.scrollTo({ top: (i - PLAYING_ROW) * ROW_HEIGHT, behavior: 'smooth' });
      }, { injector: this.injector });
    });
  }

  protected arrow(key: SortKey): string {
    const s = this.state.sort();
    return s?.key === key ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
  }

  protected aria(key: SortKey): 'ascending' | 'descending' | 'none' {
    const s = this.state.sort();
    return s?.key !== key ? 'none' : s.dir === 'asc' ? 'ascending' : 'descending';
  }

  protected seen(index: number, visible: boolean): void {
    if (visible) this.onScreen.add(index); else this.onScreen.delete(index);
    this.scheduleReport();
  }

  /** Once scrolling settles, ask for the on-screen rows' features first, then the whole list's. */
  private scheduleReport(): void {
    clearTimeout(this.reportTimer);
    this.reportTimer = setTimeout(() => {
      // Displayed order: the visible rows are the ones at these indexes of the (possibly sorted) list.
      const shown = untracked(this.sorted);
      const visible = [...this.onScreen].filter(i => i < shown.length).sort((a, b) => a - b).map(i => shown[i].id);
      this.library.wantFeatures(visible, shown.map(t => t.id));
    }, 120);
  }

  /** Camelot wheel: hue by number, lighter for major (B). */
  protected keyColor(key: string): string {
    const n = parseInt(key, 10);
    const minor = key.endsWith('A');
    return `hsl(${((n - 1) * 30 + 150) % 360} ${minor ? 70 : 65}% ${minor ? 76 : 70}%)`;
  }
}
