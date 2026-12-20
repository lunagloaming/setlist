/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlaylistDetail } from '../models/playlist';
import { isPending, pendingTrack, Track } from '../models/track';
import { MusicLibrary } from './music-library';
import { indexOfEntry, PlaybackState } from './playback-state';
import { SpotifyPlayer } from './spotify-player';

const track = (id: string, title = id): Track => ({ id, title, artists: '', album: '', durationSec: 100, color: '#000' });

/** `keepStorage`: as after a reload, reading what an earlier instance saved. */
function setup(session?: unknown, keepStorage = false) {
  if (!keepStorage) localStorage.clear();
  if (session) localStorage.setItem('setlist.session', JSON.stringify(session));
  const plays: { id: string; posMs: number }[] = [];
  /** What the player calls when a track finishes on its own. */
  let ended = () => {};
  const engine = {
    listen: (_state: unknown, onEnded: () => void) => void (ended = onEnded),
    play: async (id: string, posMs: number) => void plays.push({ id, posMs }),
    pause: async () => {},
    resume: async () => {},
    seek: async () => {},
    isLoaded: () => false,
  };
  const library = {
    targets: signal([]),
    sources: signal([]),
    busy: signal(false),
    durations: signal(new Map()),
    updated: signal(new Map<string, PlaylistDetail>()),
    loadProgress: signal(new Map<string, number>()),
    /** Fill-ins for pending entries, as the library would fetch them: pending entry → loaded track. */
    fills: new Map<Track, Track>(),
    wanted: [] as Track[][],
    async want(_id: string, entries: Track[]) { this.wanted.push(entries); },
    trackList: async () => [],
    features: signal(new Map()),
    featuresAvailable: signal(true),
    refreshIfChanged: async () => false,
    getPlaylist: async () => { throw new Error('not in this test'); },
    loadCachedFeatures: async () => {},
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: MusicLibrary, useValue: library },
      { provide: SpotifyPlayer, useValue: engine },
    ],
  });
  const state = TestBed.inject(PlaybackState);
  /** Show a playlist as the open one, as select() would once it has loaded. */
  const open = (id: string, tracks: Track[]) => {
    state.selectedId.set(id);
    state.selected.set({ id, name: id, owner: '', color: '#000', trackIds: [], tracks, durationSec: 0 } as PlaylistDetail);
  };
  return { state, plays, open, library, ended: () => ended() };
}

afterEach(() => TestBed.resetTestingModule());

describe('PlaybackState queue', () => {
  it('tells copies of a track apart: next from the second copy goes on, not back', () => {
    const { state } = setup();
    const a1 = track('a'), b = track('b'), a2 = track('a'), c = track('c');
    const list = [a1, b, a2, c];
    state.play(a2, list);
    expect(state.next()).toBe(true);
    expect(state.current()).toBe(c);
    expect(state.prev()).toBe(true);
    expect(state.current()).toBe(a2);
    expect(state.prev()).toBe(true);
    expect(state.current()).toBe(b);
  });

  it('starts a track skipped to a fifth of the way in, and never wraps', () => {
    const { state, plays } = setup();
    const list = [track('a'), track('b')];
    state.play(list[0], list);
    expect(state.next()).toBe(true);
    expect(plays.at(-1)).toEqual({ id: 'b', posMs: 20_000 });
    expect(state.next()).toBe(false);
  });

  it('starts the track after one that ended a fifth of the way in too', () => {
    const { state, plays, ended } = setup();
    const list = [track('a'), track('b')];
    state.play(list[0], list, 0);
    ended();
    expect(state.current()).toBe(list[1]);
    expect(plays.at(-1)).toEqual({ id: 'b', posMs: 20_000 });
  });

  it('follows the current sort, even with another playlist open', () => {
    const { state, open } = setup();
    const z = track('z', 'Zed'), m = track('m', 'Em'), a = track('a', 'Ay');
    open('p', [z, m, a]);
    state.play(m, state.shownTracks());
    expect(state.next()).toBe(true);
    expect(state.current()).toBe(a); // playlist order: z, m, a
    state.cycleSort('title'); // Ay, Em, Zed
    open('other', [track('x')]);
    expect(state.prev()).toBe(false); // a (Ay) is first by title
    expect(state.next()).toBe(true);
    expect(state.current()).toBe(m);
    expect(state.next()).toBe(true);
    expect(state.current()).toBe(z);
  });

  it('after the playing track is moved away, plays what followed it, a fifth in', () => {
    const { state, open, plays } = setup();
    const a = track('a'), b = track('b'), c = track('c');
    open('p', [a, b, c]);
    state.play(b, state.shownTracks());
    state.movedAway(b, 'p');
    expect(state.current()).toBe(c);
    expect(plays.at(-1)).toEqual({ id: 'c', posMs: 20_000 });
    expect(state.prev()).toBe(true);
    expect(state.current()).toBe(a); // b is no longer in the queue
  });
});

describe('PlaybackState sort', () => {
  it('is one setting for every playlist, kept across a reload', () => {
    const first = setup();
    first.open('p', []);
    first.state.cycleSort('duration');
    first.open('q', []);
    expect(first.state.sort()).toEqual({ key: 'duration', dir: 'asc' });
    TestBed.resetTestingModule();
    const reloaded = setup(undefined, true);
    expect(reloaded.state.sort()).toEqual({ key: 'duration', dir: 'asc' });
  });
});

describe('PlaybackState restore', () => {
  it('restores the track from a session saved within 30 minutes', () => {
    const { state } = setup({ track: track('a'), position: 42, playing: false, savedAt: Date.now() - 60_000 });
    expect(state.current()?.id).toBe('a');
    expect(state.position()).toBe(42);
  });

  it('discards a session older than 30 minutes', () => {
    const { state } = setup({ track: track('a'), position: 42, playing: false, savedAt: Date.now() - 31 * 60_000 });
    expect(state.current()).toBeNull();
  });
});

describe('indexOfEntry', () => {
  const a1 = track('a'), a2 = track('a'), b = track('b');
  it('prefers the very entry, then the copy at the hint, then the first copy', () => {
    expect(indexOfEntry([a1, b, a2], a2, -1)).toBe(2);
    expect(indexOfEntry([a1, b, a2], track('a'), 2)).toBe(2);
    expect(indexOfEntry([a1, b, a2], track('a'), -1)).toBe(0);
    expect(indexOfEntry([a1, b], track('x'), 0)).toBe(-1);
  });
});

describe('PlaybackState with tracks still to load', () => {
  it("doesn't play a grey row", () => {
    const { state, plays } = setup();
    state.play(pendingTrack(), [track('a')]);
    expect(state.current()).toBeNull();
    expect(plays).toEqual([]);
  });

  it('stepping onto a track not loaded yet fetches it, then plays what arrived in its place', async () => {
    const { state, open, library, plays } = setup();
    const a = track('a'), p = pendingTrack(), b = track('b');
    open('p', [a, p]);
    state.play(a, state.shownTracks());
    library.getPlaylist = (async () => {
      const d = { id: 'p', name: 'p', owner: '', color: '#000', trackIds: [], tracks: [a, b], durationSec: 0 } as PlaylistDetail;
      state.selected.set(d); // as the library's update would
      return d;
    }) as never;
    expect(state.next()).toBe(true);
    await new Promise(r => setTimeout(r));
    expect(library.wanted.at(-1)).toEqual([p]);
    expect(state.current()).toBe(b);
    expect(isPending(state.current()!)).toBe(false);
    expect(plays.at(-1)?.id).toBe('b');
  });
});
