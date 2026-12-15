/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Track } from '../models/track';
import { Move } from '../util/emotionify';
import { Emotionify } from './emotionify';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { SpotifyApiError } from './spotify-library';
import { Toasts } from './toasts';

/** A track whose Emotionify distance is d (energy = valence = d/√2), or none. */
const t = (id: string, d?: number): Track => ({
  id, title: id, artists: '', album: '', durationSec: 1, color: '#000',
  ...(d !== undefined && { energy: d / Math.SQRT2, valence: d / Math.SQRT2 }),
});

/** Apply moves as Spotify does (insert_before counts positions before the move). */
function apply(ids: string[], moves: Move[]): string[] {
  const a = [...ids];
  for (const m of moves) {
    const [x] = a.splice(m.rangeStart, 1);
    a.splice(m.insertBefore > m.rangeStart ? m.insertBefore - 1 : m.insertBefore, 0, x);
  }
  return a;
}

interface Options {
  /** Thrown by the reorder, after applying this many moves. */
  failAfter?: { moves: number; err: Error };
  featuresAvailable?: boolean;
  /** As the playlist list gives it (a large playlist from 2,000). */
  trackCount?: number;
  /** A large playlist not loaded whole yet. */
  partlyLoaded?: boolean;
}

function setup(tracks: Track[], opts: Options = {}) {
  localStorage.clear();
  let order = tracks.map(x => x.id);
  const byId = new Map(tracks.map(x => [x.id, x]));
  const messages: string[] = [];
  const reloads: string[] = [];
  const moveCalls: Move[][] = [];
  const library = {
    targets: signal([{ id: 'p', name: 'Mix', trackCount: opts.trackCount ?? tracks.length }]),
    sources: signal([]),
    featuresAvailable: signal(opts.featuresAvailable ?? true),
    trackList: async () => order.map(id => byId.get(id)!),
    // Values come with the test tracks themselves; the service falls back to them.
    ensureFeatures: async () => new Map(),
    loadedTracks: async () => (opts.partlyLoaded ? null : order.map(id => byId.get(id)!)),
    reorderTracks: async (_id: string, moves: Move[]) => {
      moveCalls.push(moves);
      const fail = opts.failAfter;
      order = apply(order, fail ? moves.slice(0, fail.moves) : moves);
      if (fail) throw fail.err;
    },
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: MusicLibrary, useValue: library },
      { provide: PlaybackState, useValue: { reload: async (id: string) => void reloads.push(id) } },
      { provide: Toasts, useValue: { show: (text: string) => messages.push(text) } },
    ],
  });
  return { emotionify: TestBed.inject(Emotionify), order: () => order, messages, reloads, moveCalls };
}

afterEach(() => TestBed.resetTestingModule());

describe('Emotionify enable', () => {
  const tracks = () => [t('c', 0.9), t('x'), t('a', 0.1), t('b', 0.5)];

  it('re-sorts the playlist into Emotionify order, then keeps it so', async () => {
    const { emotionify, order, reloads } = setup(tracks());
    await emotionify.enable('p', 'asc');
    expect(order()).toEqual(['a', 'b', 'c', 'x']); // no mood data: last
    expect(emotionify.mode('p')).toBe('asc');
    expect(JSON.parse(localStorage.getItem('setlist.emotionify')!)).toEqual({ p: 'asc' });
    expect(reloads).toEqual(['p']);
    expect(emotionify.sorting()).toBeNull();
  });

  it('re-sorts into reverse order, unknowns still last', async () => {
    const { emotionify, order } = setup(tracks());
    await emotionify.enable('p', 'desc');
    expect(order()).toEqual(['c', 'b', 'a', 'x']);
    expect(emotionify.mode('p')).toBe('desc');
  });

  it("stays off when the playlist is someone else's (Spotify refuses)", async () => {
    const { emotionify, messages } = setup(tracks(), { failAfter: { moves: 0, err: new SpotifyApiError(403, 'Forbidden') } });
    await emotionify.enable('p', 'asc');
    expect(emotionify.mode('p')).toBeUndefined();
    expect(messages.at(-1)).toContain("someone else's playlist");
  });

  it('stays off after failing part-way; choosing it again finishes the job', async () => {
    const first = setup(tracks(), { failAfter: { moves: 1, err: new Error('network down') } });
    await first.emotionify.enable('p', 'asc');
    expect(first.emotionify.mode('p')).toBeUndefined();
    expect(first.messages.at(-1)).toContain('network down');
    const partly = first.order();
    TestBed.resetTestingModule();
    const second = setup(partly.map(id => tracks().find(x => x.id === id)!));
    await second.emotionify.enable('p', 'asc');
    expect(second.order()).toEqual(['a', 'b', 'c', 'x']);
    expect(second.emotionify.mode('p')).toBe('asc');
  });

  it('does nothing without mood data', async () => {
    const { emotionify, order, messages } = setup(tracks(), { featuresAvailable: false });
    await emotionify.enable('p', 'asc');
    expect(order()).toEqual(['c', 'x', 'a', 'b']);
    expect(emotionify.mode('p')).toBeUndefined();
    expect(messages.at(-1)).toContain('mood data');
  });

  it('runs one re-sort at a time', async () => {
    const { emotionify, messages } = setup(tracks());
    const running = emotionify.enable('p', 'asc');
    await emotionify.enable('p', 'desc');
    expect(messages.at(-1)).toContain('Wait for the current re-sort');
    await running;
    expect(emotionify.mode('p')).toBe('asc');
  });

  it('turning it off keeps the order and sends nothing to Spotify', async () => {
    const { emotionify, order } = setup(tracks());
    await emotionify.enable('p', 'asc');
    emotionify.disable('p');
    expect(emotionify.mode('p')).toBeUndefined();
    expect(order()).toEqual(['a', 'b', 'c', 'x']);
  });
});

describe('Emotionify insertPosition', () => {
  it('is undefined (the end) when off, and the place by mood when on', async () => {
    const { emotionify } = setup([t('c', 0.9), t('x'), t('a', 0.1), t('b', 0.5)]);
    expect(await emotionify.insertPosition('p', t('n', 0.6))).toBeUndefined();
    await emotionify.enable('p', 'asc'); // a, b, c, x
    expect(await emotionify.insertPosition('p', t('n', 0.6))).toBe(2);
    expect(await emotionify.insertPosition('p', t('n'))).toBe(4);
  });
});

describe('Emotionify with one track added', () => {
  const sorted = () => [t('a', 0.1), t('b', 0.5), t('c', 0.9)];

  it('works out its place in memory when the list is all there, large or not', async () => {
    const { emotionify } = setup(sorted(), { trackCount: 5000 });
    (emotionify as unknown as { chosen: { set(m: Map<string, string>): void } }).chosen.set(new Map([['p', 'asc']]));
    expect(await emotionify.insertPosition('p', t('n', 0.6))).toBe(2);
  });

  it('goes at the end of a large list not loaded whole', async () => {
    const { emotionify } = setup(sorted(), { trackCount: 5000, partlyLoaded: true });
    (emotionify as unknown as { chosen: { set(m: Map<string, string>): void } }).chosen.set(new Map([['p', 'asc']]));
    expect(await emotionify.insertPosition('p', t('n', 0.6))).toBeUndefined();
  });

  it('puts a track added at the end into place with one move', async () => {
    const { emotionify, order, moveCalls } = setup([...sorted(), t('n', 0.6)], { trackCount: 5000 });
    (emotionify as unknown as { chosen: { set(m: Map<string, string>): void } }).chosen.set(new Map([['p', 'asc']]));
    const list = order().map(id => [...sorted(), t('n', 0.6)].find(x => x.id === id)!);
    await emotionify.placeInOrder('p', list, 3);
    expect(order()).toEqual(['a', 'b', 'n', 'c']);
    expect(moveCalls).toEqual([[{ rangeStart: 3, insertBefore: 2 }]]);
  });

  it('turning it on for a large list asks first, and does nothing until insisted', async () => {
    const { emotionify, moveCalls, messages } = setup([t('b', 0.5), t('a', 0.1)], { trackCount: 5000 });
    await emotionify.enable('p', 'asc');
    expect(moveCalls).toEqual([]);
    expect(emotionify.mode('p')).toBeUndefined();
    expect(messages.at(-1)).toMatch(/5,000 tracks.*Keep this tab open/);
  });
});
