import { computed, inject, Injectable, signal } from '@angular/core';
import { PlaylistDetail } from '../models/playlist';
import { Track } from '../models/track';
import { MusicLibrary } from './music-library';

/** UI state: which playlist is shown, and a fake player (no audio yet). */
@Injectable({ providedIn: 'root' })
export class PlaybackState {
  private readonly library = inject(MusicLibrary);

  readonly selectedId = signal<string | null>(null);
  readonly selected = signal<PlaylistDetail | null>(null);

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

  constructor() {
    const first = this.library.targets()[0];
    if (first) void this.select(first.id);
  }

  async select(id: string): Promise<void> {
    this.selectedId.set(id);
    const detail = await this.library.getPlaylist(id);
    if (this.selectedId() === id) this.selected.set(detail);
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
