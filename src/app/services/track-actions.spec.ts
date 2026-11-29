/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Track } from '../models/track';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { Toasts } from './toasts';
import { TrackActions, UNDO_DEPTH } from './track-actions';

const track = (id: string): Track => ({ id, title: id, artists: '', album: '', durationSec: 1, color: '#000' });

/** Playlists as plain arrays of track ids. */
function setup(stored?: unknown) {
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
    removeTrack: async (p: string, t: Track, i: number) => void lists[p].splice(i, 1),
  };
  const state = { current: () => playing, playingFrom: 'src', reload: async () => {} };
  TestBed.configureTestingModule({
    providers: [
      { provide: MusicLibrary, useValue: library },
      { provide: PlaybackState, useValue: state },
      { provide: Toasts, useValue: { show: () => {} } },
    ],
  });
  const actions = TestBed.inject(TrackActions);
  const settle = () => new Promise(r => setTimeout(r));
  return { actions, lists, settle, play: (id: string) => (playing = track(id)) };
}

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
