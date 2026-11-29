import { Injectable, signal, computed } from '@angular/core';
import { PlaylistCache, CachedPlaylist } from './playlist-cache';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Playlist, PlaylistDetail } from '../models/playlist';
import { MusicLibrary } from './music-library';

const API = 'https://api.spotify.com/v1';
const FAVOURITES_KEY = 'setlist.favourites';

interface ApiPlaylist {
  id: string;
  snapshot_id: string;
  name: string;
  owner?: { display_name?: string; id: string };
  /** Spotify renamed `tracks` to `items` in newer API versions; accept either. */
  tracks?: { total: number };
  items?: { total: number };
}

interface Page<T> {
  items: (T | null)[];
  next: string | null;
}

/** Stable placeholder cover colour until real artwork is wired in. */
function colorFor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 45% 38%)`;
}

function loadFavourites(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAVOURITES_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

@Injectable()
export class SpotifyLibrary extends MusicLibrary {
  /** In the order Spotify returned them. */
  private readonly all = signal<Playlist[]>([]);
  private readonly favouriteIds = signal<string[]>(loadFavourites());

  readonly targets = computed<Playlist[]>(() => {
    const byId = new Map(this.all().map(p => [p.id, p]));
    return this.favouriteIds().flatMap(id => byId.get(id) ?? []);
  });
  readonly sources = computed<Playlist[]>(() => {
    const fav = new Set(this.favouriteIds());
    return this.all().filter(p => !fav.has(p.id));
  });

  private readonly inFlight = signal(0);
  readonly busy = computed(() => this.inFlight() > 0);

  constructor() {
    super();
    this.loadPlaylists().catch(err => console.warn('Could not refresh playlists', err));
  }

  setFavourites(ids: string[]): void {
    this.favouriteIds.set(ids);
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify(ids));
  }

  async getPlaylist(id: string): Promise<PlaylistDetail> {
    const p = this.all().find(x => x.id === id);
    if (!p) throw new Error(`Unknown playlist ${id}`);
    // Tracks are not fetched yet.
    return { ...p, tracks: [], durationSec: 0 };
  }

  private async loadPlaylists(): Promise<void> {
    this.inFlight.update(n => n + 1);
    try {
      const cache = await PlaylistCache.open();
      // Show the cached list straight away; it is refreshed below.
      const cached = (await cache?.all().catch(() => [])) ?? [];
      if (cached.length) this.all.set(cached.map(c => c.playlist));

      const fresh: CachedPlaylist[] = [];
      // Spotify can return the same playlist twice across pages (e.g. offsets shift mid-fetch).
      const seen = new Set<string>();
      let url: string | null = `${API}/me/playlists?limit=50`;
      while (url) {
        const page: Page<ApiPlaylist> = await this.get(url);
        for (const p of page.items) {
          if (!p || seen.has(p.id)) continue;
          seen.add(p.id);
          fresh.push({
            id: p.id,
            snapshotId: p.snapshot_id,
            position: fresh.length,
            playlist: {
              id: p.id,
              name: p.name,
              owner: p.owner?.display_name ?? p.owner?.id ?? '',
              color: colorFor(p.id),
              trackIds: [],
              trackCount: (p.items ?? p.tracks)?.total ?? 0,
            },
          });
        }
        url = page.next;
        // With nothing cached, fill the list in as pages arrive.
        if (!cached.length) this.all.set(fresh.map(f => f.playlist));
      }
      this.all.set(fresh.map(f => f.playlist));
      await cache?.sync(fresh).catch(err => console.warn('Playlist cache write failed', err));
    } finally {
      this.inFlight.update(n => n - 1);
    }
  }

  private async get<T>(url: string): Promise<T> {
    let token = SpotifyAuth.accessToken();
    if (!token) {
      const r = await SpotifyAuth.refresh();
      // Offline: keep tokens and the cached list rather than bouncing to login.
      if (r === 'network') throw new Error('Spotify unreachable');
      if (r === 'ok') token = SpotifyAuth.accessToken();
    }
    const res = token
      ? await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      : null;
    if (!res || res.status === 401) {
      // Token missing or rejected: start over with the PKCE flow.
      SpotifyAuth.clear();
      await SpotifyAuth.login();
      return new Promise<T>(() => {});
    }
    if (!res.ok) throw new Error(`Spotify API ${res.status} for ${url}`);
    return res.json();
  }
}
