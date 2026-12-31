/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Track } from '../models/track';
import { Emotionify } from './emotionify';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { Toasts } from './toasts';
import { TrackActions, UNDO_DEPTH } from './track-actions';

const track = (id: string): Track => ({ id, title: id, artists: '', album: '', durationSec: 1, color: '#000' });

/** Playlists as plain arrays of track ids. */
function setup(stored?: unknown, readOnly: string[] = [], insertAt?: (playlistId: string) => number | undefined | Promise<never>) {
  localStorage.clear();
  if (stored) localStorage.setItem('setlist.undo', JSON.stringify(stored));
  const lists: { src: string[]; fav: string[]; [k: string]: string[] } = { src: ['a', 'b', 'c'], fav: [] };
  let playing = track('b');
  const library = {
    targets: signal([{ id: 'fav', name: 'Fav' }]),
    sources: signal([{ id: 'src', name: 'Src' }]),
    trackPosition: async (p: string, id: string) => lists[p].indexOf(id),
    appendTrack: async (p: string, t: Track) => lists[p].push(t.id) - 1,
    insertTrack: async (p: string, t: Track, i: number) => void lists[p].splice(i, 0, t.id),
    removeTrack: async (p: string, t: Track, i: number) => {
      if (readOnly.includes(p)) {
        hidden.add(`${p}/${t.id}`);
        return 'hidden' as const;
      }
      lists[p].splice(i, 1);
      return 'removed' as const;
    },
    unhideTrack: (p: string, id: string) => hidden.delete(`${p}/${id}`),
  };
  const hidden = new Set<string>();
  const state = { current: () => playing, playingFrom: 'src' as string | undefined, reload: async () => {}, movedAway: () => {}, whereabouts: () => ({}) };
  TestBed.configureTestingModule({
    providers: [
      { provide: MusicLibrary, useValue: library },
      { provide: PlaybackState, useValue: state },
      { provide: Toasts, useValue: { show: () => {} } },
      { provide: Emotionify, useValue: { insertPosition: async (p: string) => insertAt?.(p) } },
    ],
  });
  const actions = TestBed.inject(TrackActions);
  const settle = () => new Promise(r => setTimeout(r));
  return { actions, lists, hidden, settle, state, play: (id: string) => (playing = track(id)) };
}

describe('TrackActions delete', () => {
  it('removes the playing track from its playlist, and undo puts it back in place', async () => {
    const { actions, lists, settle } = setup();
    actions.delete();
    await settle();
    expect(lists).toEqual({ src: ['a', 'c'], fav: [] });
    actions.undo();
    await settle();
    expect(lists).toEqual({ src: ['a', 'b', 'c'], fav: [] });
  });

  it('hides it instead when the playlist cannot be edited, and undo shows it again', async () => {
    const { actions, lists, hidden, settle } = setup(undefined, ['src']);
    actions.delete();
    await settle();
    expect(lists.src).toEqual(['a', 'b', 'c']);
    expect([...hidden]).toEqual(['src/b']);
    actions.undo();
    await settle();
    expect(hidden.size).toBe(0);
  });

  it('can be undone after a reload', async () => {
    const first = setup();
    first.actions.delete();
    await first.settle();
    const saved = JSON.parse(localStorage.getItem('setlist.undo')!);
    TestBed.resetTestingModule();
    const second = setup(saved);
    second.lists.src.splice(1, 1);
    second.actions.undo();
    await second.settle();
    expect(second.lists.src).toEqual(['a', 'b', 'c']);
  });
});

describe('TrackActions on a playlist we cannot edit', () => {
  it('hides the track in the source instead of removing it, and undo shows it again', async () => {
    const { actions, lists, hidden, settle } = setup(undefined, ['src']);
    actions.send(1, false);
    await settle();
    expect(lists).toEqual({ src: ['a', 'b', 'c'], fav: ['b'] });
    expect([...hidden]).toEqual(['src/b']);
    expect(JSON.parse(localStorage.getItem('setlist.undo')!)[0].hidden).toBe(true);

    actions.undo();
    await settle();
    expect(lists).toEqual({ src: ['a', 'b', 'c'], fav: [] });
    expect(hidden.size).toBe(0);
  });
});

describe('TrackActions key presses', () => {
  it('send the track that was playing when the key was pressed, even if playback has moved on', async () => {
    const { actions, lists, settle, play } = setup();
    actions.send(1, true);
    play('c'); // e.g. the down arrow, before the copy has run
    await settle();
    expect(lists.fav).toEqual(['b']);
  });

  it('a number adds a track that came from no playlist (picked in Spotify): nothing to move it out of', async () => {
    const { actions, lists, settle, state, play } = setup();
    play('alt');
    state.playingFrom = undefined;
    actions.send(1, false);
    await settle();
    expect(lists).toEqual({ src: ['a', 'b', 'c'], fav: ['alt'] });
  });
});

describe('TrackActions into an emotionified favourite', () => {
  it('adds at the end if the place by mood cannot be worked out', async () => {
    const { actions, lists, settle } = setup(undefined, [], () => Promise.reject(new Error('features refused')));
    lists.fav.push('x', 'z');
    actions.send(1, true);
    await settle();
    expect(lists.fav).toEqual(['x', 'z', 'b']);
  });

  it('inserts at the place Emotionify gives, and undo takes it out again', async () => {
    const { actions, lists, settle } = setup(undefined, [], p => (p === 'fav' ? 1 : undefined));
    lists.fav.push('x', 'z');
    actions.send(1, false);
    await settle();
    expect(lists).toEqual({ src: ['a', 'c'], fav: ['x', 'b', 'z'] });
    actions.undo();
    await settle();
    expect(lists).toEqual({ src: ['a', 'b', 'c'], fav: ['x', 'z'] });
  });
});

describe('TrackActions undo persistence', () => {
  it('saves a move and can undo it after a "reload"', async () => {
    const first = setup();
    first.actions.send(1, false);
    await first.settle();
    expect(first.lists).toEqual({ src: ['a', 'c'], fav: ['b'] });
    const saved = JSON.parse(localStorage.getItem('setlist.undo')!);
    expect(saved).toHaveLength(1);

    TestBed.resetTestingModule();
    const second = setup(saved);
    second.lists.src.splice(0, 3, 'a', 'c');
    second.lists.fav.push('b');
    second.actions.undo();
    await second.settle();
    expect(second.lists).toEqual({ src: ['a', 'b', 'c'], fav: [] });
    expect(JSON.parse(localStorage.getItem('setlist.undo')!)).toEqual([]);
  });

  it('keeps only the most recent UNDO_DEPTH actions', async () => {
    const s = setup();
    for (let i = 0; i < UNDO_DEPTH + 3; i++) {
      s.lists.fav.length = 0; // let the same track be copied again
      s.actions.send(1, true);
      await s.settle();
    }
    expect(JSON.parse(localStorage.getItem('setlist.undo')!)).toHaveLength(UNDO_DEPTH);
  });

  it('ignores corrupt saved history', () => {
    localStorage.setItem('setlist.undo', '{not json');
    const s = setup();
    expect(s.actions).toBeTruthy();
  });
});
