/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PlaylistDetail } from '../models/playlist';
import { isPending, pendingTrack, Track } from '../models/track';
import { MusicLibrary } from './music-library';
import { indexOfEntry, PlaybackState, UNAVAILABLE_TEXT } from './playback-state';
import { EngineState, SpotifyPlayer } from './spotify-player';
import { Toasts } from './toasts';

const track = (id: string, title = id): Track => ({ id, title, artists: '', album: '', durationSec: 100, color: '#000' });

/** `keepStorage`: as after a reload, reading what an earlier instance saved. */
function setup(session?: unknown, keepStorage = false) {
  if (!keepStorage) localStorage.clear();
  if (session) localStorage.setItem('setlist.session', JSON.stringify(session));
  const plays: { id: string; posMs: number }[] = [];
  /** What the player calls when a track finishes on its own, and with every change it reports. */
  let ended = () => {};
  let report: (s: EngineState) => void = () => {};
  const engine = {
    listen: (onState: (s: EngineState) => void, onEnded: () => void) => { report = onState; ended = onEnded; },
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
  /** The player reports `t` playing (as when it is picked in the Spotify app); `waiting`: see EngineState. */
  const reports = (t: Track, waiting = false) =>
    report({ trackId: t.id, positionMs: 5000, paused: false, track: t, waiting });
  return { state, plays, open, library, ended: () => ended(), reports };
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

describe('PlaybackState with songs Spotify does not offer here', () => {
  const gone = (id: string): Track => ({ ...track(id), unavailable: true });

  it('passes over them in both directions, and when a track ends', () => {
    const { state, plays, ended } = setup();
    const list = [gone('x'), track('a'), gone('y'), gone('z'), track('b'), gone('w')];
    state.play(list[1], list);
    ended();
    expect(state.current()).toBe(list[4]);
    expect(state.next()).toBe(false);
    expect(state.prev()).toBe(true);
    expect(state.current()).toBe(list[1]);
    expect(state.prev()).toBe(false);
    expect(plays.map(p => p.id)).toEqual(['a', 'b', 'a']);
  });

  it('stops when only those are left', () => {
    const { state, ended } = setup();
    const list = [track('a'), gone('y')];
    state.play(list[0], list);
    ended();
    expect(state.isPlaying()).toBe(false);
  });

  it('says why when one is picked, and leaves what is playing alone', () => {
    const { state, plays } = setup();
    const list = [track('a'), gone('y')];
    state.play(list[0], list);
    state.play(list[1], list);
    expect(state.current()).toBe(list[0]);
    expect(state.isPlaying()).toBe(true);
    expect(plays.length).toBe(1);
    expect(TestBed.inject(Toasts).items().map(t => t.text)).toEqual([UNAVAILABLE_TEXT]);
  });

  it('skips them after a move, in the sort shown, and when starting a playlist', () => {
    const { state, open, plays } = setup();
    const a = track('a'), x = gone('x'), b = track('b');
    open('p', [x, a, x, b]);
    state.playFirst();
    expect(state.current()).toBe(a);
    state.movedAway(a, 'p');
    expect(plays.at(-1)!.id).toBe('b');
  });

  it('looks on past a page that turns out to hold only those', async () => {
    const { state, open, library } = setup();
    const a = track('a'), p1 = pendingTrack(), p2 = pendingTrack(), b = track('b'), y = gone('y');
    open('p', [a, p1, p2]);
    state.play(a, state.shownTracks());
    let list = [a, p1, p2];
    library.want = async (_id: string, entries: Track[]) => {
      list = list.map(t => (entries.includes(t) ? (t === p1 ? y : b) : t));
      open('p', list);
    };
    library.getPlaylist = (async () => state.selected()!) as never;
    expect(state.next()).toBe(true);
    await vi.waitFor(() => expect(state.current()).toBe(b));
  });
});

describe('PlaybackState following Spotify', () => {
  it('shows a track picked in Spotify, outside the playlist: no source, next/previous go back', () => {
    const { state, open, plays, reports } = setup();
    const a = track('a'), b = track('b'), c = track('c'), alt = track('alt');
    open('p', [a, b, c]);
    state.play(b, state.shownTracks());
    reports(b);
    reports(alt);
    expect(state.current()).toBe(alt);
    expect(state.playingEntry()).toBeNull();
    expect(state.playingFrom).toBeUndefined(); // so keys add it rather than move it
    expect(state.next()).toBe(true);
    expect(plays.at(-1)?.id).toBe('c'); // the one after the track left
    expect(state.playingFrom).toBe('p');
    reports(c);
    reports(alt);
    expect(state.prev()).toBe(true);
    expect(state.current()).toBe(c); // previous: the track left
  });

  it('a track picked in Spotify that is in the playlist becomes its entry', () => {
    const { state, open, reports } = setup();
    const a = track('a'), b = track('b');
    open('p', [a, b]);
    state.play(a, state.shownTracks());
    reports(a);
    reports(track('b'));
    expect(state.current()).toBe(b);
    expect(state.playingFrom).toBe('p');
  });

  it('ignores reports about the old track while the one asked for starts', () => {
    const { state, open, reports } = setup();
    const a = track('a'), b = track('b');
    open('p', [a, b]);
    state.play(a, state.shownTracks());
    reports(a);
    state.next();
    reports(a, true);
    expect(state.current()).toBe(b);
  });

  it('stops when a track picked in Spotify ends after the last track of the playlist', () => {
    const { state, open, plays, reports, ended } = setup();
    const a = track('a'), b = track('b');
    open('p', [a, b]);
    state.play(b, state.shownTracks());
    reports(b);
    reports(track('alt'));
    const before = plays.length;
    ended();
    expect(plays.length).toBe(before);
    expect(state.isPlaying()).toBe(false);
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
  const ago = (ms: number, playing: boolean) =>
    ({ track: track('a'), position: 42, playing, playlistId: 'p', queueSource: 'p', savedAt: Date.now() - ms });
  const MINUTE = 60_000;

  it('carries on by itself with a track that was playing within 30 minutes', () => {
    const { state, plays } = setup(ago(29 * MINUTE, true));
    expect(state.current()?.id).toBe('a');
    expect(plays).toEqual([{ id: 'a', posMs: 42_000 }]);
  });

  it('after that still has the track where it was left, and plays it from there when asked', () => {
    const { state, plays } = setup(ago(30 * 24 * 60 * MINUTE, true));
    expect(state.current()?.id).toBe('a');
    expect(state.position()).toBe(42);
    expect(state.playingFrom).toBe('p');
    expect(state.isPlaying()).toBe(false);
    expect(plays).toEqual([]);
    state.toggle();
    expect(plays).toEqual([{ id: 'a', posMs: 42_000 }]);
  });

  it('leaves a paused track paused, whatever its age', () => {
    for (const ms of [MINUTE, 31 * MINUTE]) {
      const { state, plays } = setup(ago(ms, false));
      expect(state.position()).toBe(42);
      expect(plays).toEqual([]);
      TestBed.resetTestingModule();
    }
  });

  it('restores a place saved without a date, or dated in the future, without starting it', () => {
    for (const savedAt of [undefined, Date.now() + 60 * MINUTE]) {
      const { state, plays } = setup({ ...ago(0, true), savedAt });
      expect(state.current()?.id).toBe('a');
      expect(plays).toEqual([]);
      TestBed.resetTestingModule();
    }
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

describe('PlaybackState startPlaylist', () => {
  const list = (id: string, tracks: Track[]) => ({ id, name: id, owner: '', color: '#000', trackIds: [], tracks, durationSec: 0 }) as PlaylistDetail;

  it('turns off any sort, for good, and plays in the playlist\'s own order', async () => {
    const { state, plays, library, open } = setup();
    const p = list('p', [track('1', 'b'), track('2', 'a'), track('3', 'c')]);
    library.getPlaylist = (async () => p) as never;
    state.cycleSort('title');
    await state.startPlaylist('p');
    expect(plays).toEqual([{ id: '1', posMs: 0 }]);
    expect(state.playingFrom).toBe('p');
    expect(state.sort()).toBeNull();
    expect(localStorage.getItem('setlist.sort')).toBe('null');
    state.next();
    expect(state.current()?.id).toBe('2');

    state.cycleSort('title'); // on the playlist already playing too
    open('p', p.tracks);
    await state.startPlaylist('p');
    expect(state.queue().map(t => t.id)).toEqual(['1', '2', '3']);
    expect(state.current()?.id).toBe('2');
  });

  it('fetches the first track of a long playlist before playing it', async () => {
    const { state, plays, library } = setup();
    const grey = pendingTrack();
    let tracks = [grey, pendingTrack()];
    library.getPlaylist = (async () => list('p', tracks)) as never;
    library.want = async (_id, entries) => { expect(entries).toEqual([grey]); tracks = [track('1'), tracks[1]]; };
    await state.startPlaylist('p');
    expect(plays.map(p => p.id)).toEqual(['1']);
  });

  it('carries on with the playlist already playing, or restarts it when asked', async () => {
    const { state, plays, library } = setup();
    library.getPlaylist = (async () => list('p', [track('1'), track('2')])) as never;
    await state.startPlaylist('p');
    state.next();
    state.toggle();
    await state.startPlaylist('p');
    expect(state.isPlaying()).toBe(true);
    expect(plays.at(-1)).toEqual({ id: '2', posMs: 20_000 });
    await state.startPlaylist('p', true);
    expect(plays.at(-1)).toEqual({ id: '1', posMs: 0 });
  });

  it('starts only the last of two playlists chosen in quick succession', async () => {
    const { state, plays, library } = setup();
    library.getPlaylist = (async (id: string) => {
      await new Promise(r => setTimeout(r, id === 'slow' ? 20 : 1));
      return list(id, [track(`${id}1`)]);
    }) as never;
    await Promise.all([state.startPlaylist('slow'), state.startPlaylist('fast')]);
    expect(plays.map(p => p.id)).toEqual(['fast1']);
  });
});

describe('PlaybackState, next track still loading', () => {
  /** Playing `a`; the track after it isn't loaded, and `arrive` or `fail` ends its loading. */
  function loading() {
    const t = setup();
    const a = track('a'), b = track('b'), c = track('c');
    t.open('p', [a, pendingTrack(), c]);
    t.state.play(a, t.state.shownTracks());
    let arrive!: () => void, fail!: (e: Error) => void;
    t.library.want = () => new Promise<void>((res, rej) => { arrive = res; fail = rej; });
    t.library.getPlaylist = (async () => ({ ...t.state.selected()!, tracks: [a, b, c] })) as never;
    const settle = () => new Promise(r => setTimeout(r, 5));
    return { ...t, a, b, c, settle, arrive: async () => { t.open('p', [a, b, c]); arrive(); await settle(); },
      fail: async () => { fail(new Error('offline')); await settle(); } };
  }

  it('plays it once it has loaded', async () => {
    const t = loading();
    t.state.next();
    await t.arrive();
    expect(t.plays.at(-1)!.id).toBe('b');
  });

  it('leaves alone a track the user picked meanwhile', async () => {
    const t = loading();
    t.state.next();
    t.state.play(t.c, t.state.shownTracks());
    await t.arrive();
    expect(t.plays.at(-1)!.id).toBe('c');
  });

  it('does not start it after a pause', async () => {
    const t = loading();
    t.state.next();
    t.state.toggle();
    await t.arrive();
    expect(t.plays.map(p => p.id)).toEqual(['a']);
    expect(t.state.isPlaying()).toBe(false);
  });

  it('shows playback as stopped if it cannot be loaded after a track ended, but not after a skip', async () => {
    const t = loading();
    t.state.next();
    await t.fail();
    expect(t.state.isPlaying()).toBe(true); // the track before plays on
    t.ended();
    await t.fail();
    expect(t.state.isPlaying()).toBe(false);
  });
});
