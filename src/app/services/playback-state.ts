/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { PlaylistDetail } from '../models/playlist';
import { isPending, Track } from '../models/track';
import { Focus, MusicLibrary } from './music-library';
import { SpotifyPlayer } from './spotify-player';
import { OptionalColumn, TableColumns } from './table-columns';
import { SORT_KEYS, SortKey, SortState, sortTracks, SortValues } from '../util/sort';
import { formatTotal, plural } from '../util/format';
import { Toasts } from './toasts';
import { logEvent } from '../util/remote-log';
/** A playlist this long (see large-playlists) gets a warning before a sort loads all of it. */
import { LARGE_PLAYLIST } from './large-playlists';

const SESSION_KEY = 'setlist.session';

/** How often the open playlist is checked for changes made elsewhere (ms), while the tab is in view. */
const CHECK_EVERY_MS = 30_000;
/** The notice that the open playlist changed elsewhere stays at least this long (ms). */
const CHANGE_NOTICE_MS = 6000;
/**
 * Set while a sort is loading the whole of a playlist, cleared when that finishes or the page is
 * closed normally. Found at start-up, it means the tab died mid-load (most likely the browser ran
 * out of memory or discarded the tab): that playlist is then shown unsorted rather than tried again.
 */
const BULK_KEY = 'setlist.bulkLoad';

/**
 * Where a track starts when the user picks or skips to it, and when it follows one that ended:
 * a fifth of the way in, past most intros.
 */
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
/** The time shown and the player's further apart than this (s) goes into the diagnostic log. */
const CLOCK_OFF_SEC = 2;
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

/** Shown for a track Spotify doesn't offer here. */
export const UNAVAILABLE_TEXT = "Spotify doesn't offer this song in your country";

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
  /** Why the open playlist couldn't be loaded, if it couldn't (shown with a Retry button). */
  readonly loadError = signal<string | null>(null);
  /** How far the open playlist's track requests have got (0..1), while some are in progress. */
  readonly loadProgress = computed<number | null>(() => {
    const id = this.selectedId();
    return id ? this.library.loadProgress().get(id) ?? null : null;
  });
  /**
   * Counts changes found on Spotify to the open playlist while it is sorted: the table then goes
   * to the top, and to the playing track once that has loaded.
   */
  readonly sortedChanged = signal(0);
  /** Each playlist's rows last on screen (the table reports them): what a change check refetches. */
  readonly onScreen = new Map<string, Track[]>();
  /** Where each playlist's list was scrolled to (px), so coming back to one returns to the same rows. */
  readonly scrollTops = new Map<string, number>();
  /**
   * Playlists shown in their own order whatever the sort, because loading all of one to sort it
   * failed or killed the tab before. Choosing a sort again (a column heading) tries once more.
   */
  readonly unsortable = signal<ReadonlySet<string>>(new Set());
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
    const source = this.queueSource();
    return source ? sortTracks(base, this.sortFor(source), this.sortValues()) : base;
  });

  /** The sort a playlist is shown in: the one in effect, unless the playlist is unsortable. */
  sortFor(id: string | null | undefined): SortState | null {
    return id && this.unsortable().has(id) ? null : this.effectiveSort();
  }
  /** Where the playing track last was in the queue (a hint for telling duplicates apart). */
  private readonly queuePos = signal(-1);
  /**
   * The playing track was picked in Spotify (the app, controlling the Setlist device) and isn't in
   * the queue: keys add it rather than move it, and next/previous go back to the queue at `leftAt`.
   */
  private readonly outside = signal(false);
  /** The queue entry that was playing when Spotify took over (see `outside`). */
  private leftAt: Track | null = null;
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
  private readonly toasts = inject(Toasts);
  /** Playlists being loaded whole for a sort. */
  private readonly bulkLoads = new Set<string>();

  constructor() {
    this.engine.listen(
      s => {
        if (this.unloading) return;
        const followed = s.trackId !== this.current()?.id;
        if (followed) {
          // Still about the track we've just moved off, while the one asked for starts.
          if (s.waiting) return;
          this.followSpotify(s.track);
        }
        const shown = this.position(), reported = Math.floor(s.positionMs / 1000);
        if (!followed && Math.abs(shown - reported) > CLOCK_OFF_SEC) logEvent('clock', { shown, reported, paused: s.paused, playing: this.isPlaying() });
        this.position.set(reported);
        if (this.isPlaying() === s.paused) this.setPlaying(!s.paused);
        else if (followed) this.savePlayback(); // so a reload comes back to it
      },
      () => this.finished(),
      // The player is gone or never started: show it as paused, so the next press plays again.
      () => { if (!this.unloading && this.isPlaying()) this.setPlaying(false); },
    );
    this.restorePlayback();
    // Capture the exact position when the page goes away (refresh, close, tab switch).
    // Once the page is going away, take the final snapshot and then stop saving: the player
    // reports "paused" as it is torn down, which would otherwise overwrite "playing".
    addEventListener('pagehide', () => {
      this.savePlayback();
      this.unloading = true;
      this.clearBulkMark(); // a normal close, not a crash
    });
    addEventListener('pageshow', () => { // restored from the back/forward cache
      this.unloading = false;
      for (const id of this.bulkLoads) this.markBulk(id);
    });
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.savePlayback();
      else void this.checkForChanges();
    });
    this.noticeCrash();

    // Every so often, check the open playlist for changes made elsewhere and merge them in.
    const checks = setInterval(() => void this.checkForChanges(), CHECK_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(checks));

    // Tracks that arrive in the background (pages of a long playlist, changes merged in): show
    // them in the open playlist, and keep the queue's playlist up to date when it isn't the open one.
    let applied = new Map<string, PlaylistDetail>();
    effect(() => {
      const updated = this.library.updated();
      const id = this.selectedId();
      const source = this.queueSource();
      untracked(() => {
        const d = id ? updated.get(id) : undefined;
        if (d && d !== applied.get(id!) && this.selected()?.id === id) this.selected.set(d);
        const q = source && source !== id ? updated.get(source) : undefined;
        if (q && q !== applied.get(source!) && this.queueBase().length > 1) this.queueBase.set(q.tracks);
      });
      applied = new Map(updated);
    });

    // A sort shows the loaded tracks in order at once; the rest of the playlist loads behind them.
    effect(() => {
      const p = this.selected();
      if (p?.unloaded && this.sortFor(p.id)) untracked(() => this.loadAllForSort(p));
    });

    // The tracks either side of the playing one are loaded ahead, so next and previous don't wait.
    effect(() => {
      const queue = this.queue();
      const i = this.queueIndex();
      const source = this.queueSource();
      if (!source || i < 0) return;
      const near = [queue[i - 1], queue[i + 1]].filter((t): t is Track => isPending(t));
      if (near.length) untracked(() => this.library.want(source, near).catch(() => {}));
    });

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
    if (resume && !track.unavailable) void this.engine.play(track.id, this.position() * 1000).catch(() => {});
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
      ? { track: cur, queueSource: this.playingFrom, position: this.position(), playing: this.isPlaying() }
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
    this.loadError.set(null);
    this.selectedId.set(id);
    this.save({ playlistId: id });
    // Show the header straight away; tracks arrive once loaded (immediately if cached).
    const known = [...this.library.targets(), ...this.library.sources()].find(p => p.id === id);
    if (known) this.selected.set({ ...known, tracks: [], durationSec: 0 });
    this.loading.set(true);
    // Meanwhile, check the cached copy is still current; if not, show the reloaded playlist.
    const changed = this.library.refreshIfChanged(id, this.focusOf(id), () => this.noticeChange(id)).catch(err => {
      console.warn('Could not check playlist for changes', err);
      return false;
    });
    try {
      const detail = await this.library.getPlaylist(id);
      if (this.selectedId() === id) this.selected.set(detail);
      if ((await changed) && this.selectedId() === id) {
        const fresh = await this.library.getPlaylist(id);
        if (this.selectedId() === id) {
          this.selected.set(fresh);
          if (this.sortFor(id)) this.sortedChanged.update(n => n + 1);
        }
      }
    } catch (err) {
      console.warn('Could not load playlist', err);
      if (this.selectedId() === id) this.loadError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.selectedId() === id) this.loading.set(false);
    }
  }

  private checkingChanges = false;

  /**
   * A change made elsewhere is being merged into the open playlist: say so, so rows moving under
   * the mouse make sense. The notice stays while the playlist's pages are loading, and at least
   * CHANGE_NOTICE_MS.
   */
  private noticeChange(id: string): void {
    if (this.selectedId() !== id) return;
    const name = [...this.library.targets(), ...this.library.sources()].find(p => p.id === id)?.name ?? 'This playlist';
    const started = Date.now();
    this.toasts.show(`“${name}” was changed on Spotify (another device or a collaborator): updating the list…`,
      'changed', 10 * 60_000, undefined, 'info');
    clearInterval(this.changeTimer);
    this.changeTimer = setInterval(() => {
      const busy = this.library.loadProgress().has(id) || this.bulkLoads.has(id) || this.library.refreshing?.(id);
      if ((busy && Date.now() - started < 5 * 60_000) || Date.now() - started < CHANGE_NOTICE_MS) return;
      clearInterval(this.changeTimer);
      this.toasts.dismiss('changed');
    }, 250);
  }

  private changeTimer: ReturnType<typeof setInterval> | undefined;

  /**
   * What matters in a playlist when it has changed: the playing track if it plays from there, and
   * the rows on screen. Sorted or not: a sorted playlist then loads the rest in the background (see
   * loadAllForSort), its rows updating as pages arrive.
   */
  private focusOf(id: string): Focus {
    const playing = this.queueSource() === id ? this.playingEntry() ?? undefined : undefined;
    return { playing, onScreen: this.onScreen.get(id) ?? [] };
  }

  /**
   * Has the open playlist changed on Spotify (another device, a collaborator)? If so the library
   * merges the change into what is shown: a track or three added or moved, not a new list.
   */
  private async checkForChanges(): Promise<void> {
    const id = this.selectedId();
    if (!id || this.checkingChanges || this.loading() || document.visibilityState !== 'visible') return;
    this.checkingChanges = true;
    try {
      if (await this.library.refreshIfChanged(id, this.focusOf(id), () => this.noticeChange(id))) {
        await this.reload(id);
        if (this.selectedId() === id && this.sortFor(id)) this.sortedChanged.update(n => n + 1);
      }
    } catch (err) {
      console.warn('Could not check playlist for changes', err);
    } finally {
      this.checkingChanges = false;
    }
  }

  /**
   * Load every track of a playlist for the sort, warning first if it is a big one. Memory errors
   * and a tab that dies mid-load (see BULK_KEY) leave the playlist in its own order instead.
   */
  private loadAllForSort(p: PlaylistDetail): void {
    if (this.bulkLoads.has(p.id)) return;
    this.bulkLoads.add(p.id);
    const count = p.tracks.length;
    if (count >= LARGE_PLAYLIST) {
      const sec = this.library.durations().get(p.id);
      const size = `${plural(count, 'track')}${sec ? ` (${formatTotal(sec)})` : ''}`;
      this.toasts.show(`“${p.name}” has ${size}. Sorting it means loading every one, which takes a while `
        + 'and a lot of the browser’s memory. Sorted tracks show as they arrive.', `bulk:${p.id}`, 10_000, undefined, 'info');
    }
    this.markBulk(p.id, p.name);
    this.library.trackList(p.id).then(() => {}, err => {
      const outOfMemory = err instanceof RangeError || (err instanceof DOMException && err.name === 'QuotaExceededError');
      console.warn('Could not load the whole playlist for sorting', err);
      if (outOfMemory) this.unsortable.update(s => new Set(s).add(p.id));
      this.toasts.show(outOfMemory
        ? `The browser ran short of memory loading “${p.name}”, so it stays in playlist order`
        : `Couldn't load all of “${p.name}” to sort it: ${err instanceof Error ? err.message : String(err)}`,
        `bulk:${p.id}`, 10_000);
    }).finally(() => {
      this.bulkLoads.delete(p.id);
      if (!this.bulkLoads.size) this.clearBulkMark();
      else for (const id of this.bulkLoads) this.markBulk(id);
    });
  }

  private markBulk(id: string, name?: string): void {
    try {
      const known = [...this.library.targets(), ...this.library.sources()].find(x => x.id === id);
      localStorage.setItem(BULK_KEY, JSON.stringify({ id, name: name ?? known?.name ?? 'a playlist' }));
    } catch { /* storage full or disabled */ }
  }

  private clearBulkMark(): void {
    try {
      localStorage.removeItem(BULK_KEY);
    } catch { /* storage disabled */ }
  }

  /**
   * At start-up: did the last visit end mid-way through loading a playlist for a sort (the tab
   * crashed or was killed, most likely for memory), or did the browser discard this tab?
   */
  private noticeCrash(): void {
    let mark: { id?: unknown; name?: unknown } | null = null;
    try {
      mark = JSON.parse(localStorage.getItem(BULK_KEY) ?? 'null');
    } catch { /* unreadable: nothing to report */ }
    this.clearBulkMark();
    if (mark && typeof mark.id === 'string') {
      this.unsortable.update(s => new Set(s).add(mark.id as string));
      this.toasts.show(`Setlist stopped while loading all of “${String(mark.name)}” to sort it, probably out of memory. `
        + 'It shows in playlist order for now; choose a sort to try again.', 'crash', 15_000);
    } else if ((document as Document & { wasDiscarded?: boolean }).wasDiscarded) {
      this.toasts.show('The browser closed this tab to save memory; Setlist picked up where it left off', 'crash', 10_000);
    }
  }

  /** Column header click: ascending, then descending, then back to natural order. */
  cycleSort(key: SortKey): void {
    // Choosing a sort tries again on a playlist that couldn't be sorted before.
    const open = this.selectedId();
    if (open && this.unsortable().has(open)) this.unsortable.update(u => { const n = new Set(u); n.delete(open); return n; });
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
    if (isPending(track)) return; // a grey row: not loaded yet
    if (this.refuse(track)) return;
    const fromOpenPlaylist = from === this.displayed || from === this.shownTracks();
    const source = fromOpenPlaylist ? (this.selected()?.id ?? undefined) : undefined;
    this.queueSource.set(source);
    this.queueBase.set(source ? this.shownTracks() : from);
    this.playEntry(track, position);
  }

  /**
   * Spotify is playing a track Setlist didn't ask for (picked in the Spotify app): show it as the
   * playing track. Its queue entry if it is in the queue; otherwise the track itself, outside it.
   */
  private followSpotify(track: Track): void {
    this.turnSeq++;
    const queue = this.queue();
    const k = indexOfEntry(queue, track, this.queuePos());
    if (k >= 0) {
      this.outside.set(false);
      this.leftAt = null;
      this.queuePos.set(k);
      this.current.set(queue[k]);
      return;
    }
    if (!this.outside()) this.leftAt = this.playingEntry(); // where to come back to
    this.outside.set(true);
    this.current.set(track);
  }

  /** Say so if Spotify doesn't offer the track here. */
  private refuse(track: Track): boolean {
    if (track.unavailable) this.toasts.show(UNAVAILABLE_TEXT, 'edit');
    return !!track.unavailable;
  }

  /** Start a queue entry (the queue itself unchanged). */
  private playEntry(track: Track, position: number): void {
    this.turnSeq++;
    this.outside.set(false);
    this.leftAt = null;
    this.current.set(track);
    this.queuePos.set(indexOfEntry(this.queue(), track, -1));
    this.position.set(position);
    this.setPlaying(true);
    this.engine.play(track.id, position * 1000).catch(() => this.setPlaying(false));
  }

  /** Double-clicking a track starts it a fifth of the way in. */
  playClicked(track: Track, from: Track[] = this.displayed ?? this.shownTracks()): void {
    this.play(track, from, introSkip(track));
  }

  /** The playlist the current track is being played from, if known (not for one picked in Spotify). */
  get playingFrom(): string | undefined {
    return this.outside() ? undefined : this.queueSource();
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

  /**
   * Bumped whenever the user (or the queue) turns to something else: a track, a playlist, pause. What
   * was still loading in order to be played then is dropped when it arrives.
   */
  private turnSeq = 0;

  /**
   * Open a playlist and play it from its first track, or, if it is the one playing already, carry on
   * where it is; `restart` starts that one from the top too. For the mobile interface, where choosing
   * a playlist plays it: there is no table to pick a track from. It shows no sort either, so any sort
   * (chosen on the desktop, or restored from a backup) is turned off: playlists play in their own order.
   */
  async startPlaylist(id: string, restart = false): Promise<void> {
    const seq = ++this.turnSeq;
    if (this.sort()) this.setSort(null);
    if (!restart && this.current() && this.playingFrom === id) {
      if (!this.isPlaying()) this.resumePlayback();
      return;
    }
    if (this.selectedId() !== id || !this.selected()?.tracks.length) void this.select(id);
    const first = async () => {
      const tracks = (await this.library.getPlaylist(id)).tracks;
      return { tracks, track: tracks.find(t => !t.unavailable) };
    };
    try {
      let top = await first();
      // A long playlist: its first page hasn't loaded yet (or holds nothing that can be played here).
      for (let asked: Track | undefined; top.track && isPending(top.track) && top.track !== asked;) {
        asked = top.track;
        await this.library.want(id, [top.track]);
        top = await first();
      }
      if (seq !== this.turnSeq) return;
      if (!top.track || isPending(top.track)) return void this.toasts.show('There is nothing to play in this playlist', 'edit');
      this.queueSource.set(id);
      this.queueBase.set(top.tracks);
      this.playEntry(top.track, 0);
    } catch (err) {
      console.warn('Could not start the playlist', err);
      if (seq === this.turnSeq) this.toasts.show(`Couldn't load this playlist: ${err instanceof Error ? err.message : String(err)}`, 'edit', 8000);
    }
  }

  /** Start the open playlist from the top of what is displayed. */
  playFirst(): void {
    const first = (this.displayed ?? this.shownTracks()).find(t => !t.unavailable);
    if (first) this.play(first);
  }

  toggle(): void {
    if (!this.current()) {
      this.playFirst();
      return;
    }
    if (this.isPlaying()) {
      this.turnSeq++;
      this.setPlaying(false);
      void this.engine.pause();
    } else {
      this.resumePlayback();
    }
  }

  /** Resume the current track, starting it on the player first if the player has not loaded it. */
  private resumePlayback(): void {
    const cur = this.current();
    if (!cur || this.refuse(cur)) return;
    this.setPlaying(true);
    if (this.engine.isLoaded(cur.id)) void this.engine.resume();
    else this.engine.play(cur.id, this.position() * 1000).catch(() => this.setPlaying(false));
  }

  /** A track finished on its own: on to the next, or stop at the end of the queue. */
  private finished(): void {
    const cur = this.current();
    if (this.step(1, true) || !cur) return; // the next track starts past its intro too
    this.position.set(cur.durationSec);
    this.setPlaying(false);
  }

  /**
   * Neighbouring track in the queue: the playlist the current track was started from, in the order
   * it was shown. Never wraps and never leaves that playlist; returns false at either end.
   */
  next(): boolean { return this.step(1); }
  prev(): boolean { return this.step(-1); }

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

  /** For the diagnostic log: the order in effect, and where a track is in the queue (-1: not in it). */
  whereabouts(trackId: string, playlistId: string | undefined): Record<string, unknown> {
    const queue = this.queue();
    return {
      sort: this.sortFor(this.queueSource()), fromHere: this.queueSource() === playlistId, open: this.selectedId() === playlistId,
      at: queue.findIndex(t => t.id === trackId), playingAt: this.queueIndex(), of: queue.length, pending: queue.filter(isPending).length,
    };
  }

  /**
   * The playing track was just moved out of the playlist it is playing from: go on to the track
   * that followed it, or stop if it was the last one. Does nothing if something else is playing.
   */
  movedAway(track: Track, sourceId: string): void {
    if (this.current()?.id !== track.id || this.queueSource() !== sourceId) return;
    const queue = this.queue();
    const i = this.queueIndex();
    const n = i >= 0 ? nextPlayable(queue, i + 1, 1) : undefined;
    // Take it out of the queue now; the reloaded playlist will agree.
    if (i >= 0) this.queueBase.update(b => b.filter(t => t !== queue[i]));
    if (n && isPending(n)) {
      void this.stepToPending(n, 1, false);
    } else if (n) {
      this.playEntry(n, introSkip(n)); // straight after a move or delete: the user is skipping through
    } else {
      this.setPlaying(false);
      void this.engine.pause();
    }
  }

  /**
   * Move to the previous/next track in the queue, starting it a fifth of the way in; false if there
   * isn't one. Tracks Spotify doesn't offer here are passed over. `ended`: because one finished.
   */
  private step(delta: number, ended = false): boolean {
    const queue = this.queue();
    const i = this.queueIndex();
    const pos = this.queuePos();
    let at = -1;
    const left = this.outside() && this.leftAt ? indexOfEntry(queue, this.leftAt, pos) : -1;
    if (left >= 0) {
      // Back from a track picked in Spotify: previous is the one left, next the one after it.
      at = delta > 0 ? left + 1 : left;
    } else if (i < 0 && this.current() && pos >= 0) {
      // The playing track was taken out of the queue (e.g. hidden in its playlist): what followed
      // it now sits where it was, and what preceded it is just before.
      at = delta > 0 ? pos : pos - 1;
    } else if (i >= 0) {
      at = i + delta;
    }
    const n = nextPlayable(queue, at, delta);
    if (n && isPending(n)) {
      void this.stepToPending(n, delta, ended);
      return true;
    }
    if (n) this.playEntry(n, introSkip(n));
    return !!n;
  }

  /**
   * The next track hasn't loaded yet (a long playlist): fetch it, then play what is in its place, unless
   * the user has turned to something else meanwhile. If nothing can be played after a track that
   * `ended`, playback has stopped.
   */
  private async stepToPending(n: Track, delta: number, ended: boolean): Promise<void> {
    const seq = ++this.turnSeq;
    const source = this.queueSource();
    const k = this.queue().indexOf(n);
    try {
      if (!source || k < 0) return;
      await this.library.want(source, [n]);
      const d = await this.library.getPlaylist(source);
      if (seq !== this.turnSeq) return;
      this.queueBase.set(source === this.selectedId() ? this.shownTracks() : d.tracks);
      const loaded = nextPlayable(this.queue(), k, delta);
      if (loaded && loaded !== n && isPending(loaded)) return await this.stepToPending(loaded, delta, ended);
      if (loaded && !isPending(loaded)) return this.playEntry(loaded, introSkip(loaded));
    } catch (err) {
      console.warn('Could not load the next track', err);
      if (seq === this.turnSeq) this.toasts.show("Couldn't load the next track", 'edit');
    } finally {
      if (ended && seq === this.turnSeq) this.setPlaying(false); // still here: nothing was played
    }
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

/** The first track from `at` on (backwards if `delta` is negative) that Spotify offers here, if any. */
function nextPlayable(list: Track[], at: number, delta: number): Track | undefined {
  if (at < 0) return undefined;
  while (list[at]?.unavailable) at += delta < 0 ? -1 : 1;
  return list[at];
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
