/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Track } from '../models/track';
import { MusicLibrary } from '../services/music-library';
import { PlaybackState } from '../services/playback-state';
import { formatClock, formatDate } from '../util/format';
import { SortKey, sortTracks } from '../util/sort';
import { OPTIONAL_COLUMNS, OptionalColumn, TableColumns } from '../services/table-columns';
import { Cover } from './cover';
import { InView } from './in-view';

/** Height of a track row in pixels (kept in step with the stylesheet below). */
const ROW_HEIGHT = 47;
/** A track that starts playing is scrolled to this row on screen (0-based: the 4th). */
const PLAYING_ROW = 3;
/**
 * A sort on BPM, key or mood needs those values first: until they've loaded (or this many ms have
 * passed), the list isn't shown, so it doesn't appear in one order and then jump to another.
 */
const MAX_SORT_WAIT_MS = 2000;
const FEATURE_SORTS: readonly SortKey[] = ['bpm', 'key', 'mood'];

@Component({
  selector: 'app-track-table',
  host: {
    '[style.--cols]': 'columns.gridTemplate()',
    '(document:click)': 'closeOnOutside($event)',
    '(document:keydown.escape)': 'menuOpen.set(false)',
  },
  imports: [Cover, InView],
  template: `
    <div class="row head">
      <span class="num">#</span>
      <button class="h" (click)="state.cycleSort('title')" [attr.aria-sort]="aria('title')">Title{{ arrow('title') }}</button>
      @if (cols().album) {
        <button class="h" (click)="state.cycleSort('album')" [attr.aria-sort]="aria('album')">Album{{ arrow('album') }}</button>
      }
      @if (cols().added) {
        <button class="h" (click)="state.cycleSort('added')" [attr.aria-sort]="aria('added')">Date Added{{ arrow('added') }}</button>
      }
      @if (cols().bpm) {
        <button class="h bpm" (click)="state.cycleSort('bpm')" [attr.aria-sort]="aria('bpm')">BPM{{ arrow('bpm') }}</button>
      }
      @if (cols().key) {
        <button class="h" (click)="state.cycleSort('key')" [attr.aria-sort]="aria('key')">Key{{ arrow('key') }}</button>
      }
      @if (cols().mood) {
        <button class="h" title="Emotionify order (distance from origin on valence and energy)"
          (click)="state.cycleSort('mood')" [attr.aria-sort]="aria('mood')">Energy / valence{{ arrow('mood') }}</button>
      }
      <button class="h dur" (click)="state.cycleSort('duration')" [attr.aria-sort]="aria('duration')">Duration{{ arrow('duration') }}</button>
      <span class="col-menu">
        <button class="cols" aria-label="Choose columns" title="Choose columns" aria-haspopup="menu"
          [attr.aria-expanded]="menuOpen()" (click)="menuOpen.set(!menuOpen())">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor"
            d="M1 2h4v12H1zM6 2h4v12H6zM11 2h4v12h-4z" opacity=".9"/></svg>
        </button>
        @if (menuOpen()) {
          <div class="menu" role="menu">
            <div class="fixed">#, Title and Duration are always shown</div>
            @for (c of optional; track c.id) {
              <button role="menuitemcheckbox" [attr.aria-checked]="columns.ticked()[c.id]"
                [disabled]="!columns.available()[c.id]" (click)="columns.toggle(c.id)"
                [attr.title]="columns.available()[c.id] ? null : 'Spotify doesn’t give this app this data'">
                <span class="check">{{ columns.ticked()[c.id] && columns.available()[c.id] ? '✓' : '' }}</span>{{ c.label }}
              </button>
            }
          </div>
        }
      </span>
    </div>
    <div class="body" #body (wheel)="userScrolled = true" (touchmove)="userScrolled = true"
      (pointerdown)="$event.target === $event.currentTarget && (userScrolled = true)">
      @if (waiting()) { <p class="waiting" role="status">Sorting…</p> }
      @for (t of waiting() ? [] : sorted(); track $index; let i = $index) {
        @let f = library.features().get(t.id);
        @let bpm = f?.bpm ?? t.bpm;
        @let key = f?.key ?? t.key;
        @let energy = f?.energy ?? t.energy;
        @let valence = f?.valence ?? t.valence;
        <div class="row" [class.playing]="isPlayingRow(t)" [class.hidden]="state.hiddenIds().has(t.id)"
          [attr.title]="state.hiddenIds().has(t.id) ? 'Hidden: moved out of a playlist you can’t edit' : null"
          (click)="state.playClicked(t, sorted())"
          appInView (inViewChange)="seen(i, $event)">
          <span class="num">
            @if (isPlayingRow(t)) { <span class="note">♪</span> } @else { {{ i + 1 }} }
          </span>
          <span class="title">
            <app-cover [color]="t.color" [src]="t.imageUrl" [size]="36" />
            <span class="tt"><span class="t1">{{ t.title }}</span><span class="t2">{{ t.artists }}</span></span>
          </span>
          @if (cols().album) { <span class="album">{{ t.album }}</span> }
          @if (cols().added) { <span class="added">{{ date(t.addedAt) }}</span> }
          @if (cols().bpm) { <span class="bpm">{{ bpm }}</span> }
          @if (cols().key) { <span>@if (key) { <span class="key" [style.background]="keyColor(key)">{{ key }}</span> }</span> }
          @if (cols().mood) {
            <span class="bars">
              @if (energy !== undefined) { <i class="e" [style.width.%]="energy * 100"></i> }
              @if (valence !== undefined) { <i class="v" [style.width.%]="valence * 100"></i> }
            </span>
          }
          <span class="dur">{{ clock(t.durationSec) }}</span>
          <span></span>
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; flex: 1; }
    .row { display: grid; align-items: center; gap: 12px; padding: 0 16px; border-radius: 6px;
      grid-template-columns: var(--cols); }
    .col-menu { position: relative; display: flex; justify-content: flex-end; }
    .cols { background: none; border: 0; padding: 4px; margin: 0; color: var(--muted); cursor: pointer; display: flex;
      border-radius: 4px; }
    .cols:hover, .cols[aria-expanded="true"] { color: var(--text); background: var(--hover); }
    .menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 10; min-width: 200px; padding: 4px;
      background: #282830; border-radius: 6px; box-shadow: 0 8px 24px rgba(0, 0, 0, .5); }
    .menu button { display: flex; width: 100%; align-items: center; background: none; border: 0; border-radius: 4px;
      padding: 9px 10px; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .menu button:hover:not(:disabled), .menu button:focus-visible { background: var(--selected); outline: none; }
    .menu button:disabled { color: var(--muted); cursor: default; }
    .menu .fixed { padding: 8px 10px 6px; font-size: 11px; color: var(--muted); white-space: nowrap; }
    .check { width: 20px; color: var(--accent); }
    .added { font-size: 13px; color: var(--text-2); white-space: nowrap; }
    .h { background: none; border: 0; padding: 0; margin: 0; font: inherit; color: inherit; text-align: left;
      cursor: pointer; white-space: nowrap; }
    .h:hover { color: var(--text); }
    .h.bpm, .h.dur { text-align: right; }
    .head { font-size: 12px; color: var(--muted); height: 36px; border-bottom: 1px solid var(--line);
      margin: 0 8px; padding: 0 8px; }
    .body { overflow-y: auto; flex: 1; padding: 8px; }
    .body .row { height: 47px; cursor: default; }
    .waiting { margin: 8px 16px; font-size: 13px; color: var(--muted); }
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
  protected readonly date = formatDate;
  protected readonly columns = inject(TableColumns);
  protected readonly cols = this.columns.shown;
  protected readonly optional = OPTIONAL_COLUMNS;
  protected readonly menuOpen = signal(false);
  /** The sort in effect (one on a hidden column counts as none); shared with the play queue. */
  private readonly sort = this.state.effectiveSort;
  /** Set when the sort changes: the list then goes to the playing track, or to the top. */
  private readonly resorted = signal(false);

  /** Indexes of the rows currently on screen (rows are reused as the track list changes). */
  private readonly onScreen = new Set<number>();
  private reportTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
  private readonly injector = inject(Injector);
  /** Waiting for the values a feature sort needs before showing the list. */
  protected readonly waiting = signal(false);
  private waitSeq = 0;
  /** The user has scrolled the list since it was last scrolled to the playing track. */
  protected userScrolled = false;

  /** The tracks in displayed order: the playlist's own order, or sorted by a column. */
  protected readonly sorted = computed(() => sortTracks(this.tracks(), this.sort(), this.state.sortValues()));
  /** This list is the one playing (so the playing row is the exact entry, not any copy of the track). */
  private readonly playingFromHere = computed(() =>
    !!this.state.selectedId() && this.state.selectedId() === this.state.playingFromId());

  constructor() {
    // A new track list or sort needs its features asked for even before any row reports visibility.
    effect(() => {
      this.tracks();
      this.sort();
      this.scheduleReport();
    });
    // The player follows what is displayed (see PlaybackState.setDisplayed).
    effect(() => this.state.setDisplayed(this.state.selected()?.id ?? null, this.sorted()));
    // Sorted by BPM, key or mood: load those values before showing the list (see MAX_SORT_WAIT_MS).
    // Only when a playlist is opened or that sort is chosen, not when the open playlist changes
    // (a track moved in or out), which would blank the list and lose the scroll position.
    let waitedFor = '';
    effect(() => {
      const tracks = this.tracks();
      const s = this.sort();
      const what = `${this.state.selectedId()}|${s?.key}`;
      if (!s || !FEATURE_SORTS.includes(s.key) || !tracks.length) {
        if (!tracks.length) waitedFor = ''; // a playlist still loading: wait once its tracks arrive
        ++this.waitSeq;
        return this.waiting.set(false);
      }
      if (what === waitedFor) return;
      waitedFor = what;
      const seq = ++this.waitSeq;
      untracked(() => {
        this.waiting.set(true);
        const done = () => { if (seq === this.waitSeq) this.waiting.set(false); };
        setTimeout(done, MAX_SORT_WAIT_MS);
        // Only what's cached: fetching here as well as in the background would double the requests.
        this.library.loadCachedFeatures(tracks.map(t => t.id)).then(done, done);
      });
    });
    // A new sort (a column heading clicked): go to the playing track if it plays from this list,
    // else to the top of the newly sorted list (see the next effect).
    let lastSort: string | undefined;
    effect(() => {
      const key = JSON.stringify(this.sort());
      if (lastSort !== undefined && key !== lastSort) untracked(() => this.resorted.set(true));
      lastSort = key;
    });
    // The playing track is kept at the 4th row on screen (the browser stops at the list's ends): when
    // it starts, when its playlist shows up (as after a refresh), and when the order changes under it
    // (a sort, or values arriving); for a change other than a new sort, only if the user hasn't
    // scrolled the list since.
    let pinned: { entry: Track; index: number } | undefined;
    effect(() => {
      const resorted = this.resorted();
      if (this.waiting()) return;
      const list = this.sorted();
      const here = this.playingFromHere();
      const entry = here ? this.state.playingEntry() : this.state.current();
      const i = !entry ? -1 : here ? list.indexOf(entry) : list.findIndex(t => t.id === entry.id);
      if (resorted) {
        untracked(() => this.resorted.set(false));
        if (!here || i < 0) return this.scrollTo(0, 'auto');
      }
      if (!entry || i < 0) return;
      const sameTrack = pinned?.entry.id === entry.id;
      if (!resorted && sameTrack && (pinned!.index === i || this.userScrolled)) {
        pinned = { entry, index: i };
        return;
      }
      pinned = { entry, index: i };
      // A new track glides into place; the same track moved by a re-sort is followed at once.
      this.scrollTo((i - PLAYING_ROW) * ROW_HEIGHT, sameTrack ? 'auto' : 'smooth');
    });
  }

  /** Scroll the list once it has rendered; counts as Setlist's own scroll, not the user's. */
  private scrollTo(top: number, behavior: ScrollBehavior): void {
    this.userScrolled = false;
    afterNextRender(() => this.body().nativeElement.scrollTo({ top, behavior }), { injector: this.injector });
  }

  /** The row of the playing track: in the list it plays from, that exact entry; elsewhere, any copy. */
  protected isPlayingRow(t: Track): boolean {
    return this.playingFromHere() ? t === this.state.playingEntry() : this.state.current()?.id === t.id;
  }

  protected arrow(key: SortKey): string {
    const s = this.sort();
    return s?.key === key ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
  }

  protected aria(key: SortKey): 'ascending' | 'descending' | 'none' {
    const s = this.sort();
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

  protected closeOnOutside(e: MouseEvent): void {
    if (this.menuOpen() && !(e.target as Element | null)?.closest('.col-menu')) this.menuOpen.set(false);
  }

  /** Camelot wheel: hue by number, lighter for major (B). */
  protected keyColor(key: string): string {
    const n = parseInt(key, 10);
    const minor = key.endsWith('A');
    return `hsl(${((n - 1) * 30 + 150) % 360} ${minor ? 70 : 65}% ${minor ? 76 : 70}%)`;
  }
}
