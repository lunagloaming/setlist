/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MusicLibrary } from './music-library';
import { TableColumns } from './table-columns';

function setup(features: boolean) {
  localStorage.clear();
  const featuresAvailable = signal(features);
  TestBed.configureTestingModule({ providers: [{ provide: MusicLibrary, useValue: { featuresAvailable } }] });
  return { columns: TestBed.inject(TableColumns), featuresAvailable };
}

afterEach(() => TestBed.resetTestingModule());

describe('TableColumns', () => {
  it('shows everything but Date Added by default', () => {
    const { columns } = setup(true);
    expect(columns.shown()).toEqual({ album: true, added: false, bpm: true, key: true, mood: true });
  });

  it('shows Date Added instead of the feature columns when features are withheld', () => {
    const { columns } = setup(false);
    expect(columns.shown()).toEqual({ album: true, added: true, bpm: false, key: false, mood: false });
    expect(columns.available().bpm).toBe(false);
  });

  it('remembers a choice, and keeps Date Added (between Album and BPM) in the grid order', () => {
    const { columns } = setup(true);
    columns.toggle('added');
    columns.toggle('album');
    expect(JSON.parse(localStorage.getItem('setlist.columns')!)).toEqual({ added: true, album: false });
    expect(columns.gridTemplate()).toBe('32px minmax(180px, 3fr) 110px 48px 56px 100px 72px 24px');
  });
});
