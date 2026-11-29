import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { MusicLibrary } from './music-library';

const SESSION_KEY = 'setlist.session';

/** What survives a page refresh. Extend (current track, position) as playback becomes real. */
interface Session {
  playlistId?: string;
}

function loadSession(): Session {
  try {
    const v = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
    return v && typeof v === 'object' && typeof v.playlistId === 'string' ? { playlistId: v.playlistId } : {};
  } catch {
    return {};
  }
}

/** UI state: which playlist is shown, and a fake player (no audio yet). */
@Injectable({ providedIn: 'root' })
export class PlaybackState {
  private readonly library = inject(MusicLibrary);

  readonly selectedId = signal<string | null>(null);
  readonly selected = signal<PlaylistDetail | null>(null);
  readonly loading = signal(false);

  readonly current = signal<Track | null>(null);
  private queue: Track[] = [];
  readonly isPlaying = signal(false);
  readonly position = signal(0);
  readonly remaining = computed(() => (this.current()?.durationSec ?? 0) - this.position());

  /** Target indexes (0-based) that contain the current track. */
  readonly currentTargets = computed(() => {
    const t = this.current();
    return this.library.targets().map(p => !!t && p.trackIds.includes(t.id));
  });

  private timer: ReturnType<typeof setInterval> | undefined;

  private session = loadSession();

  constructor() {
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
        if (id && !this.selectedId()) void this.select(id);
      });
    });
  }

  private save(patch: Session): void {
    this.session = { ...this.session, ...patch };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
    } catch { /* storage full or disabled: just don't remember */ }
  }

  async select(id: string): Promise<void> {
    this.selectedId.set(id);
    this.save({ playlistId: id });
    // Show the header straight away; tracks arrive once loaded (immediately if cached).
    const known = [...this.library.targets(), ...this.library.sources()].find(p => p.id === id);
    if (known) this.selected.set({ ...known, tracks: [], durationSec: 0 });
    this.loading.set(true);
    try {
      const detail = await this.library.getPlaylist(id);
      if (this.selectedId() === id) this.selected.set(detail);
    } catch (err) {
      console.warn('Could not load playlist', err);
    } finally {
      if (this.selectedId() === id) this.loading.set(false);
    }
  }

  play(track: Track, from: Track[] = this.selected()?.tracks ?? []): void {
    this.queue = from;
    this.current.set(track);
    this.position.set(0);
    this.setPlaying(true);
  }

  toggle(): void {
    if (!this.current()) {
      const first = this.selected()?.tracks[0];
      if (first) this.play(first);
      return;
    }
    this.setPlaying(!this.isPlaying());
  }

  next(): void { this.step(1); }
  prev(): void { this.step(-1); }

  seek(sec: number): void { this.position.set(sec); }

  private step(delta: number): void {
    const cur = this.current();
    const i = cur ? this.queue.findIndex(t => t.id === cur.id) : -1;
    const n = this.queue[i + delta];
    if (n) this.play(n, this.queue);
  }

  private setPlaying(on: boolean): void {
    this.isPlaying.set(on);
    clearInterval(this.timer);
    if (on) {
      this.timer = setInterval(() => {
        const cur = this.current();
        if (!cur) return;
        if (this.position() + 1 >= cur.durationSec) this.next();
        else this.position.update(p => p + 1);
      }, 1000);
    }
  }
}
