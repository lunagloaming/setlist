/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { isPending, Track } from '../models/track';
import { MusicLibrary } from '../services/music-library';
import { PlaybackState, UNAVAILABLE_TEXT } from '../services/playback-state';
import { formatClock, formatDate } from '../util/format';
import { SortKey, sortTracks } from '../util/sort';
import { OPTIONAL_COLUMNS, OptionalColumn, TableColumns } from '../services/table-columns';
import { Cover } from './cover';
import { Toasts } from '../services/toasts';

/** Height of a track row in pixels (kept in step with the stylesheet below). */
const ROW_HEIGHT = 47;
/** Top padding of the list body (px), kept in step with the stylesheet. */
const BODY_PAD = 8;
/**
 * Only the rows on screen exist (a playlist can have thousands): plus this many either side,
 * so a scroll doesn't show blank space before they are made. Tracks still to load are asked for
 * over the same span, so a short scroll finds them already there.
 */
const OVERSCAN = 15;
/**
 * Rows not loaded yet are asked for once the list has stayed put this long (ms) after a jump of
 * more than a couple of screens (scrubbing the scroll bar), so the pages flown past aren't
 * fetched; after a short scroll (the wheel), almost at once (SHORT_SETTLE_MS).
 */
const JUMP_SETTLE_MS = 600;
const SHORT_SETTLE_MS = 80;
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
  imports: [Cover],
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
      (pointerdown)="$event.target === $event.currentTarget && (userScrolled = true)" (scroll)="scrolled()">
      @if (waiting()) { <p class="waiting" role="status">Sorting…</p> }
      <div class="rows" [style.height.px]="waiting() ? 0 : sorted().length * rowHeight">
      <div class="window" [style.transform]="'translateY(' + range().first * rowHeight + 'px)'">
      @for (t of waiting() ? [] : rows(); track t; let j = $index) {
        @let i = range().first + j;
        @if (pending(t)) {
          <div class="row pending" aria-busy="true">
            <span class="num">{{ i + 1 }}</span>
            <span class="title"><span class="ph-cover"></span><span class="tt"><i class="ph"></i><i class="ph short"></i></span></span>
            @for (c of placeholderCols(); track $index) { <span><i class="ph short"></i></span> }
            <span></span>
          </div>
        } @else {
        @let f = library.features().get(t.id);
        @let bpm = f?.bpm ?? t.bpm;
        @let key = f?.key ?? t.key;
        @let energy = f?.energy ?? t.energy;
        @let valence = f?.valence ?? t.valence;
        <div class="row" [class.playing]="isPlayingRow(t)" [class.hidden]="state.hiddenIds().has(t.id)"
          [class.unavailable]="t.unavailable" [attr.aria-disabled]="t.unavailable ? true : null"
          [attr.title]="state.hiddenIds().has(t.id) ? 'Hidden: moved out of a playlist you can’t edit' : t.unavailable ? unavailableText : null"
          (dblclick)="state.playClicked(t, sorted())" (mousedown)="keepSelection($event)">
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
      }
      </div>
      </div>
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
    .rows { position: relative; }
    .window { will-change: transform; }
    /* A track not loaded yet: grey bars where its details will be. */
    .row.pending .ph { display: block; height: 9px; width: 60%; border-radius: 4px; background: var(--line); }
    .row.pending .ph.short { width: 35%; margin-top: 6px; }
    .row.pending span > .ph.short { margin-top: 0; }
    .row.pending .ph-cover { width: 36px; height: 36px; border-radius: 4px; background: var(--line); flex: none; }
    .body .row { height: 47px; cursor: default; }
    .waiting { margin: 8px 16px; font-size: 13px; color: var(--muted); }
    .body .row:hover { background: var(--hover); }
    .row.playing { background: var(--selected); color: var(--accent); }
    .row.hidden { opacity: .5; }
    .row.unavailable { opacity: .4; filter: grayscale(1); }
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
  /** The sort in effect for this playlist (see PlaybackState.sortFor); shared with the play queue. */
  private readonly sort = computed(() => this.state.sortFor(this.state.selectedId()));
  /** Set when the sort changes: the list then goes to the playing track, or to the top. */
  private readonly resorted = signal(false);

  protected readonly rowHeight = ROW_HEIGHT;
  protected readonly pending = isPending;
  protected readonly unavailableText = UNAVAILABLE_TEXT;
  /** Where the list is scrolled to and how tall it is on screen (px): which rows exist follows. */
  private readonly scrollTop = signal(0);
  private readonly viewHeight = signal(800);
  /** The rows on screen, plus OVERSCAN either side: indexes into `sorted`, last one excluded. */
  protected readonly range = computed(() => {
    const n = this.sorted().length;
    const top = Math.max(0, this.scrollTop() - BODY_PAD);
    const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(n, Math.ceil((top + this.viewHeight()) / ROW_HEIGHT) + OVERSCAN);
    return { first, last: Math.max(first, last) };
  });
  protected readonly rows = computed(() => {
    const { first, last } = this.range();
    return this.sorted().slice(first, last);
  });
  /** One grey cell per optional column shown, for rows not loaded yet. */
  protected readonly placeholderCols = computed(() => {
    const c = this.cols();
    return [c.album, c.added, c.bpm, c.key, c.mood, true].filter(Boolean);
  });
  /** Asking for rows not loaded yet waits for the list to settle (see JUMP_SETTLE_MS). */
  private wantTimer: ReturnType<typeof setTimeout> | undefined;
  /** Scroll position (px) the rows were last asked for at. */
  private wantedAt = 0;
  private reportTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly toasts = inject(Toasts);
  /** Waiting for the values a feature sort needs before showing the list. */
  protected readonly waiting = signal(false);
  private waitSeq = 0;
  /** The user has scrolled the list since it was last scrolled to the playing track. */
  protected userScrolled = false;

  /** The tracks in displayed order: the playlist's own order, or sorted by a column. */
  protected readonly sorted = computed(() => sortTracks(this.tracks(), this.sort(), this.state.sortValues()));
  /** The playlist whose saved scroll position has been put back (see the effect below). */
  private restoredFor: string | null = null;
  /** This list is the one playing (so the playing row is the exact entry, not any copy of the track). */
  private readonly playingFromHere = computed(() =>
    !!this.state.selectedId() && this.state.selectedId() === this.state.playingFromId());

  constructor() {
    // The list's height on screen decides how many rows exist.
    afterNextRender(() => {
      const el = this.body().nativeElement;
      const measure = () => this.viewHeight.set(el.clientHeight || 800);
      measure();
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        this.destroyRef.onDestroy(() => ro.disconnect());
      }
    });
    // A new track list, sort or scroll position: ask for the features of the rows on screen, and
    // for the tracks of rows not loaded yet.
    effect(() => {
      this.tracks();
      this.sort();
      this.range();
      this.scheduleReport();
    });
    effect(() => {
      const id = this.state.selectedId();
      const rows = this.rows();
      // Rows actually on screen (without the overscan): a change check refetches their pages.
      const { first } = this.range();
      const top = Math.floor(Math.max(0, this.scrollTop() - BODY_PAD) / ROW_HEIGHT) - first;
      const onScreen = rows.slice(Math.max(0, top), Math.max(0, top) + Math.ceil(this.viewHeight() / ROW_HEIGHT));
      if (id && onScreen.length) this.state.onScreen.set(id, onScreen);
      const wanted = rows.filter(isPending);
      clearTimeout(this.wantTimer);
      if (!id || !wanted.length) return;
      const scrolledTo = this.scrollTop();
      const jumped = Math.abs(scrolledTo - this.wantedAt) > 2 * this.viewHeight();
      this.wantTimer = setTimeout(() => {
        this.wantedAt = scrolledTo;
        this.library.want(id, wanted).catch(err => {
          console.warn('Could not load tracks', err);
          this.toasts.show(`Couldn't load these tracks: ${err instanceof Error ? err.message : String(err)}`, 'tracks', 8000);
        });
      }, jumped ? JUMP_SETTLE_MS : SHORT_SETTLE_MS);
    });
    // Coming back to a playlist: the list returns to where it was (the playing track is then left
    // where it is, rather than scrolled to).
    effect(() => {
      const id = this.state.selectedId();
      const n = this.sorted().length;
      if (!id || id === this.restoredFor || !n || this.waiting()) return;
      this.restoredFor = id;
      const top = this.state.scrollTops.get(id);
      if (top === undefined) return;
      untracked(() => {
        this.scrollTo(top, 'auto', 'back to where this playlist was');
        this.userScrolled = true;
      });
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
    // A new sort (a column heading clicked), or a sorted playlist that changed on Spotify: go to
    // the playing track if it plays from this list and has loaded, else to the top of the list,
    // which fills in as pages arrive, until the playing track turns up (see the next effect).
    let lastSort: string | undefined;
    effect(() => {
      const key = JSON.stringify(this.sort());
      if (lastSort !== undefined && key !== lastSort) untracked(() => this.resorted.set(true));
      lastSort = key;
    });
    let lastChange = this.state.sortedChanged();
    effect(() => {
      const change = this.state.sortedChanged();
      if (change !== lastChange) untracked(() => this.resorted.set(true));
      lastChange = change;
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
        if (!here || i < 0) {
          pinned = undefined; // so the playing track is scrolled to when it turns up
          return this.scrollTo(0, 'auto', resorted ? 'sorted (or changed while sorted): to the top' : 'to the top');
        }
      }
      if (!entry || i < 0) return;
      const sameTrack = pinned?.entry.id === entry.id;
      if (!resorted && sameTrack && (pinned!.index === i || this.userScrolled)) {
        pinned = { entry, index: i };
        return;
      }
      pinned = { entry, index: i };
      // A new track glides into place; the same track moved by a re-sort is followed at once.
      this.scrollTo((i - PLAYING_ROW) * ROW_HEIGHT, sameTrack ? 'auto' : 'smooth',
        sameTrack ? `following the playing track, now row ${i + 1}` : `to the playing track, row ${i + 1}`);
    });
  }

  /** Scroll the list once it has rendered; counts as Setlist's own scroll, not the user's. */
  private scrollTo(top: number, behavior: ScrollBehavior, why: string): void {
    console.debug('[setlist] scrolling the track list:', why, { top });
    this.userScrolled = false;
    this.scrollTop.set(top); // make those rows (and ask for them) without waiting for the scroll event
    afterNextRender(() => this.body().nativeElement.scrollTo({ top, behavior }), { injector: this.injector });
  }

  /** The list scrolled: follow it with the rows, and remember the place for coming back. */
  protected scrolled(): void {
    const top = this.body().nativeElement.scrollTop;
    this.scrollTop.set(top);
    const id = this.state.selectedId();
    // Not while a playlist is still being put back (its list may be empty, or not yet scrolled).
    if (id && id === this.restoredFor && this.sorted().length) this.state.scrollTops.set(id, top);
  }

  /** A double-click plays the row: don't let it also select a word of the row's text. */
  protected keepSelection(e: MouseEvent): void {
    if (e.detail > 1) e.preventDefault();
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

  /** Once scrolling settles, ask for the on-screen rows' features first, then the whole list's. */
  private scheduleReport(): void {
    clearTimeout(this.reportTimer);
    this.reportTimer = setTimeout(() => {
      // Displayed order: the visible rows are the ones at these indexes of the (possibly sorted) list.
      const shown = untracked(this.sorted);
      const visible = untracked(this.rows).map(t => t.id);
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
