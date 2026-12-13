/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { MusicLibrary } from './music-library';
import { SpotifyPlayer } from './spotify-player';
import { OptionalColumn, TableColumns } from './table-columns';
import { SORT_KEYS, SortKey, SortState, sortTracks, SortValues } from '../util/sort';

const SESSION_KEY = 'setlist.session';

/** Where a track starts when the user picks or skips to it: a fifth of the way in, past most intros. */
function introSkip(track: Track): number {
  return Math.floor(track.durationSec * 0.2);
}
/** The column sort: one for every playlist, kept indefinitely (unlike the session). */
const SORT_KEY = 'setlist.sort';

function loadSort(): SortState | null {
  try {
    const so = JSON.parse(localStorage.getItem(SORT_KEY) ?? 'null');
    return so && SORT_KEYS.includes(so.key) && (so.dir === 'asc' || so.dir === 'desc') ? { key: so.key, dir: so.dir } : null;
  } catch {
    return null;
  }
}

/** Saved state older than this (ms) is discarded: the next visit starts afresh. */
const SESSION_MAX_AGE = 30 * 60_000;
/**
 * A playing track that comes back within this long (ms) carries on from where it would have got to
 * meanwhile (a refresh); after a longer gap it picks up where it was left.
 */
const CATCH_UP_WINDOW = 30_000;
/** While playing, save the position this often (in ticks of one second). */
const SAVE_EVERY = 5;

/** What survives a page refresh. */
interface Session {
  playlistId?: string;
  /** The current track, kept whole so it shows before any playlist has loaded. */
  track?: Track;
  /** Playlist the queue came from, so next/previous work again after a refresh. */
  queueSource?: string;
  position?: number;
  playing?: boolean;
  /** Epoch ms of the last save (of anything). */
  savedAt?: number;
}

function loadSession(): Session {
  try {
    const v = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
    if (!v || typeof v !== 'object') return {};
    // Too old (or from before saves were dated): start afresh.
    const age = typeof v.savedAt === 'number' ? Date.now() - v.savedAt : NaN;
    if (!(age >= 0 && age < SESSION_MAX_AGE)) return {};
    const s: Session = {};
    if (typeof v.playlistId === 'string') s.playlistId = v.playlistId;
    const t = v.track;
    if (t && typeof t.id === 'string' && typeof t.durationSec === 'number' && typeof t.title === 'string') {
      s.track = t;
      if (typeof v.queueSource === 'string') s.queueSource = v.queueSource;
      if (typeof v.position === 'number') s.position = v.position;
      s.playing = v.playing === true;
    }
    s.savedAt = v.savedAt;
    return s;
  } catch {
    return {};
  }
}

/**
 * Which playlist is shown, the column sort, and playback: the playing track, its position, and the
 * play queue (the playlist it was started from, in the sorted order the table shows).
 */
@Injectable({ providedIn: 'root' })
export class PlaybackState {
  private readonly library = inject(MusicLibrary);
  private readonly engine = inject(SpotifyPlayer);
  private readonly columns = inject(TableColumns);

  readonly selectedId = signal<string | null>(null);
  readonly selected = signal<PlaylistDetail | null>(null);
  readonly loading = signal(false);
  /** Show the open playlist's hidden tracks too (dimmed); off again when another playlist opens. */
  readonly showHidden = signal(false);
  /** The open playlist's tracks as the table shows them: with or without the hidden ones. */
  readonly shownTracks = computed(() => {
    const p = this.selected();
    return (this.showHidden() && p?.allTracks) || p?.tracks || [];
  });
  readonly hiddenIds = computed(() => new Set(this.selected()?.hiddenIds ?? []));
  /** The column sort, as chosen (the same for every playlist); null is a playlist's own order. */
  readonly sort = signal<SortState | null>(loadSort());
  /** The sort in effect: one on a column that is hidden counts as none. */
  readonly effectiveSort = computed(() => {
    const s = this.sort();
    const col = s?.key;
    return s && (col === 'title' || col === 'duration' || this.columns.shown()[col as OptionalColumn]) ? s : null;
  });
  /** The values a sort can use for a track: loaded audio features, else what the track carries. */
  readonly sortValues = computed(() => {
    const feats = this.library.features();
    return (t: Track): SortValues => {
      const f = feats.get(t.id);
      return { bpm: f?.bpm ?? t.bpm, key: f?.key ?? t.key, energy: f?.energy ?? t.energy, valence: f?.valence ?? t.valence };
    };
  });

  /**
   * The playing track. When it was started from a list, this is that list's own entry, so a track
   * that appears twice is told apart from its other copy.
   */
  readonly current = signal<Track | null>(null);
  readonly isPlaying = signal(false);
  readonly position = signal(0);
  readonly remaining = computed(() => (this.current()?.durationSec ?? 0) - this.position());

  /** Playlist the queue comes from, if it came from one. */
  private readonly queueSource = signal<string | undefined>(undefined);
  /** The queue's tracks in their own order: the source playlist as shown, or the list played from. */
  private readonly queueBase = signal<Track[]>([]);
  /**
   * The play queue in play order: a source playlist sorted as the table shows it (so next and
   * previous follow the screen, even after the sort changes or when another playlist is open).
   */
  readonly queue = computed(() => {
    const base = this.queueBase();
    return this.queueSource() ? sortTracks(base, this.effectiveSort(), this.sortValues()) : base;
  });
  /** Where the playing track last was in the queue (a hint for telling duplicates apart). */
  private readonly queuePos = signal(-1);
  /** Index of the playing track in the queue, or -1 (e.g. it was taken out of it). */
  readonly queueIndex = computed(() => {
    const cur = this.current();
    return cur ? indexOfEntry(this.queue(), cur, this.queuePos()) : -1;
  });
  /** The queue entry that is playing: the exact copy, for highlighting and scrolling to it. */
  readonly playingEntry = computed(() => this.queue()[this.queueIndex()] ?? null);

  private timer: ReturnType<typeof setInterval> | undefined;
  private ticks = 0;
  private unloading = false;
  /** The track list the table is currently showing (identity matters; see play()). */
  private displayed: Track[] | null = null;

  private session = loadSession();

  constructor() {
    this.engine.listen(
      s => {
        if (this.unloading) return;
        // Ignore reports about a track we've since moved off.
        if (s.trackId !== this.current()?.id) return;
        this.position.set(Math.floor(s.positionMs / 1000));
        if (this.isPlaying() === s.paused) this.setPlaying(!s.paused);
      },
      () => this.finished(),
    );
    this.restorePlayback();
    // Capture the exact position when the page goes away (refresh, close, tab switch).
    // Once the page is going away, take the final snapshot and then stop saving: the player
    // reports "paused" as it is torn down, which would otherwise overwrite "playing".
    addEventListener('pagehide', () => {
      this.savePlayback();
      this.unloading = true;
    });
    addEventListener('pageshow', () => { this.unloading = false; }); // restored from the back/forward cache
    addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.savePlayback(); });

    // Restore the last playlist once the library knows about it; failing that, the first favourite.
    let restored = false;
    effect(() => {
      const all = [...this.library.targets(), ...this.library.sources()];
      const busy = this.library.busy();
      if (restored || !all.length) return;
      const saved = this.session.playlistId;
      const found = saved && all.some(p => p.id === saved);
      // The list may still be arriving; don't give up on the saved playlist until it is complete.
      if (saved && !found && busy) return;
      restored = true;
      untracked(() => {
        const id = found ? saved : this.library.targets()[0]?.id;
        if (id && !this.selectedId()) {
          void this.select(id);
        }
      });
    });
    this.restoreQueue();
  }

  /** The track, position and play/pause state, straight from the last session. */
  private restorePlayback(): void {
    const s = this.session;
    if (!s.track) return;
    const track = s.track;
    const elapsed = Date.now() - (s.savedAt ?? 0);
    const resume = s.playing === true;
    const catchUp = resume && elapsed >= 0 && elapsed < CATCH_UP_WINDOW;
    console.debug('[setlist] restoring playback', { playing: s.playing, elapsedMs: elapsed, resume });
    // After a refresh, a playing track carries on from where it would have got to meanwhile.
    const position = (s.position ?? 0) + (catchUp ? Math.floor(elapsed / 1000) : 0);
    this.queueBase.set([track]);
    this.queueSource.set(s.queueSource);
    this.current.set(track);
    this.position.set(Math.max(0, Math.min(position, track.durationSec - (resume ? 1 : 0))));
    // Playing resumes only once the player confirms it; if the browser blocks autoplay we stay paused.
    if (resume) void this.engine.play(track.id, this.position() * 1000).catch(() => {});
  }

  /**
   * Once the library knows the playlist the queue came from, load it so next/previous work, in the
   * current sort (with the cached audio features a sort on them needs).
   */
  private restoreQueue(): void {
    const source = this.queueSource();
    if (!source) return;
    let done = false;
    effect(() => {
      const known = [...this.library.targets(), ...this.library.sources()].some(p => p.id === source);
      const busy = this.library.busy();
      if (done || (!known && busy)) return;
      done = true;
      if (!known) return;
      untracked(() => {
        this.library.getPlaylist(source).then(d => {
          const cur = this.current();
          // Only if nothing else has taken over the queue meanwhile.
          if (this.queueSource() === source && cur && this.queueBase().length === 1 && d.tracks.some(t => t.id === cur.id)) {
            this.queueBase.set(d.tracks);
            void this.library.loadCachedFeatures(d.tracks.map(t => t.id));
          }
        }, err => console.warn('Could not restore the play queue', err));
      });
    });
  }

  private savePlayback(): void {
    if (this.unloading) return;
    const cur = this.current();
    this.save(cur
      ? { track: cur, queueSource: this.queueSource(), position: this.position(), playing: this.isPlaying() }
      : { track: undefined, queueSource: undefined, position: undefined, playing: undefined });
  }

  private save(patch: Session): void {
    this.session = { ...this.session, ...patch, savedAt: Date.now() };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
    } catch { /* storage full or disabled: just don't remember */ }
  }

  async select(id: string): Promise<void> {
    if (this.selectedId() !== id) this.showHidden.set(false);
    this.selectedId.set(id);
    this.save({ playlistId: id });
    // Show the header straight away; tracks arrive once loaded (immediately if cached).
    const known = [...this.library.targets(), ...this.library.sources()].find(p => p.id === id);
    if (known) this.selected.set({ ...known, tracks: [], durationSec: 0 });
    this.loading.set(true);
    // Meanwhile, check the cached copy is still current; if not, show the reloaded playlist.
    const changed = this.library.refreshIfChanged(id).catch(err => {
      console.warn('Could not check playlist for changes', err);
      return false;
    });
    try {
      const detail = await this.library.getPlaylist(id);
      if (this.selectedId() === id) this.selected.set(detail);
      if ((await changed) && this.selectedId() === id) {
        const fresh = await this.library.getPlaylist(id);
        if (this.selectedId() === id) this.selected.set(fresh);
      }
    } catch (err) {
      console.warn('Could not load playlist', err);
    } finally {
      if (this.selectedId() === id) this.loading.set(false);
    }
  }

  /** Column header click: ascending, then descending, then back to natural order. */
  cycleSort(key: SortKey): void {
    const s = this.sort();
    this.setSort(s?.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null);
  }

  private setSort(s: SortState | null): void {
    this.sort.set(s);
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(s));
    } catch { /* only for this session */ }
  }

  /**
   * The table tells us what it shows for the open playlist (sorted or not). If that is the playlist
   * being played from, its tracks become the queue's (they change when the playlist is edited or
   * reloaded), so next/previous and a track ending on its own follow what is on screen.
   */
  setDisplayed(playlistId: string | null, tracks: Track[]): void {
    this.displayed = tracks;
    if (playlistId && playlistId === this.queueSource() && tracks.length) this.queueBase.set(this.shownTracks());
  }

  /**
   * Play `track` from the list `from`. If that is the open playlist (as the table shows it), the
   * playlist becomes the queue's source; otherwise the list itself is the queue.
   */
  play(track: Track, from: Track[] = this.displayed ?? this.shownTracks(), position = 0): void {
    const fromOpenPlaylist = from === this.displayed || from === this.shownTracks();
    const source = fromOpenPlaylist ? (this.selected()?.id ?? undefined) : undefined;
    this.queueSource.set(source);
    this.queueBase.set(source ? this.shownTracks() : from);
    this.playEntry(track, position);
  }

  /** Start a queue entry (the queue itself unchanged). */
  private playEntry(track: Track, position: number): void {
    this.current.set(track);
    this.queuePos.set(indexOfEntry(this.queue(), track, -1));
    this.position.set(position);
    this.setPlaying(true);
    this.engine.play(track.id, position * 1000).catch(() => this.setPlaying(false));
  }

  /** Clicking a track starts it a fifth of the way in. */
  playClicked(track: Track, from: Track[] = this.displayed ?? this.shownTracks()): void {
    this.play(track, from, introSkip(track));
  }

  /** The playlist the current track is being played from, if known. */
  get playingFrom(): string | undefined {
    return this.queueSource();
  }
  /** The same, as a signal for templates. */
  readonly playingFromId = this.queueSource.asReadonly();

  /** The playlist changed in the library's cache (no network needed): show it as it now is. */
  async reload(id: string): Promise<void> {
    if (this.selectedId() !== id) return;
    const detail = await this.library.getPlaylist(id);
    if (this.selectedId() === id) this.selected.set(detail);
  }

  /** Forget what we hid in the open playlist, so it shows as Spotify has it again. */
  async resetHidden(): Promise<void> {
    const id = this.selectedId();
    if (!id) return;
    this.library.resetHidden(id);
    this.showHidden.set(false);
    await this.reload(id);
  }

  /** Start the open playlist from the top of what is displayed. */
  playFirst(): void {
    const first = (this.displayed ?? this.shownTracks())[0];
    if (first) this.play(first);
  }

  toggle(): void {
    if (!this.current()) {
      this.playFirst();
      return;
    }
    if (this.isPlaying()) {
      this.setPlaying(false);
      void this.engine.pause();
    } else {
      this.resumePlayback();
    }
  }

  /** Resume the current track, starting it on the player first if the player has not loaded it. */
  private resumePlayback(): void {
    const cur = this.current();
    if (!cur) return;
    this.setPlaying(true);
    if (this.engine.isLoaded(cur.id)) void this.engine.resume();
    else this.engine.play(cur.id, this.position() * 1000).catch(() => this.setPlaying(false));
  }

  /** A track finished on its own: on to the next, or stop at the end of the queue. */
  private finished(): void {
    const cur = this.current();
    if (this.step(1) || !cur) return;
    this.position.set(cur.durationSec);
    this.setPlaying(false);
  }

  /**
   * Neighbouring track in the queue: the playlist the current track was started from, in the order
   * it was shown. Never wraps and never leaves that playlist; returns false at either end.
   */
  next(): boolean { return this.step(1, true); }
  prev(): boolean { return this.step(-1, true); }

  seek(sec: number): void {
    this.position.set(sec);
    this.savePlayback();
    void this.engine.seek(sec * 1000);
  }

  /**
   * Move within the current track by a fraction of its duration (negative to rewind).
   * See seekBySeconds for the rules.
   */
  seekBy(fraction: number): boolean {
    const cur = this.current();
    return !!cur && this.seekBySeconds(cur.durationSec * fraction);
  }

  /**
   * Move within the current track by a number of seconds (negative to rewind). Never leaves the
   * track: if the move would pass either end, nothing happens. Resumes playback if paused.
   * Returns whether it moved.
   */
  seekBySeconds(delta: number): boolean {
    const cur = this.current();
    if (!cur) return false;
    const to = Math.round(this.position() + delta);
    if (to < 0 || to >= cur.durationSec) return false;
    this.position.set(to);
    void this.engine.seek(to * 1000);
    // Seeking a paused track also resumes it.
    if (this.isPlaying()) this.savePlayback(); else this.resumePlayback();
    return true;
  }

  /**
   * The playing track was just moved out of the playlist it is playing from: go on to the track
   * that followed it, or stop if it was the last one. Does nothing if something else is playing.
   */
  movedAway(track: Track, sourceId: string): void {
    if (this.current()?.id !== track.id || this.queueSource() !== sourceId) return;
    const queue = this.queue();
    const i = this.queueIndex();
    const n = i >= 0 ? queue[i + 1] : undefined;
    // Take it out of the queue now; the reloaded playlist will agree.
    if (i >= 0) this.queueBase.update(b => b.filter(t => t !== queue[i]));
    if (n) {
      this.playEntry(n, introSkip(n)); // straight after a move or delete: the user is skipping through
    } else {
      this.setPlaying(false);
      void this.engine.pause();
    }
  }

  /**
   * Move to the previous/next track in the queue; false if there isn't one. `skipIntro`: start it
   * a fifth of the way in, as when the user steps (a track that follows one ending starts at 0).
   */
  private step(delta: number, skipIntro = false): boolean {
    const queue = this.queue();
    const i = this.queueIndex();
    const pos = this.queuePos();
    let n: Track | undefined;
    if (i < 0 && this.current() && pos >= 0) {
      // The playing track was taken out of the queue (e.g. hidden in its playlist): what followed
      // it now sits where it was, and what preceded it is just before.
      n = queue[delta > 0 ? pos : pos - 1];
    } else if (i >= 0) {
      n = queue[i + delta];
    }
    if (n) this.playEntry(n, skipIntro ? introSkip(n) : 0);
    return !!n;
  }

  private setPlaying(on: boolean): void {
    this.isPlaying.set(on);
    clearInterval(this.timer);
    this.savePlayback();
    if (on) {
      this.ticks = 0;
      this.timer = setInterval(() => {
        const cur = this.current();
        if (!cur) return;
        // Between the player's reports, count seconds locally. The player tells us when a track ends.
        this.position.update(p => Math.min(p + 1, cur.durationSec));
        if (++this.ticks % SAVE_EVERY === 0) this.savePlayback();
      }, 1000);
    }
  }
}

/**
 * Where `track` is in `list`: the very entry if it is there (copies of a track that appears twice
 * are different entries), else the copy at `hint`, else the first copy; -1 if absent.
 */
export function indexOfEntry(list: Track[], track: Track, hint: number): number {
  const exact = list.indexOf(track);
  if (exact >= 0) return exact;
  if (list[hint]?.id === track.id) return hint;
  return list.findIndex(t => t.id === track.id);
}
