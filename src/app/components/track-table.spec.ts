/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { appConfig } from '../app.config';
import { pendingTrack, Track } from '../models/track';
import { DummyLibrary } from '../services/dummy-library';
import { MusicLibrary } from '../services/music-library';
import { PlaybackState } from '../services/playback-state';
import { TrackTable } from './track-table';

const track = (i: number): Track => ({ id: `t${i}`, title: `Track ${i}`, artists: '', album: '', durationSec: 200, color: '#000' });

class WantingLibrary extends DummyLibrary {
  readonly wanted: Track[][] = [];
  override async want(_id: string, entries: Track[]): Promise<void> {
    this.wanted.push(entries);
  }
}

describe('TrackTable with a long playlist', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [TrackTable],
      providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: WantingLibrary }],
    });
  });

  it('makes only the rows on screen, grey ones for tracks not loaded, and asks for those', async () => {
    // 7,589 entries: the first page loaded, the rest still to come.
    const tracks = [...Array.from({ length: 100 }, (_, i) => track(i)), ...Array.from({ length: 7489 }, pendingTrack)];
    const state = TestBed.inject(PlaybackState);
    state.selectedId.set('big');
    const fixture = TestBed.createComponent(TrackTable);
    fixture.componentRef.setInput('tracks', tracks);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = el.querySelectorAll('.body .row');
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.length).toBeLessThan(100);
    // The scroll area is as tall as the whole list.
    expect((el.querySelector('.rows') as HTMLElement).style.height).toBe(`${7589 * 47}px`);

    // Scrolled deep into the list: grey rows, and those entries are asked for.
    const body = el.querySelector('.body') as HTMLElement;
    body.scrollTop = 5000 * 47;
    body.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(el.querySelectorAll('.body .row.pending').length).toBeGreaterThan(10);
    expect(el.querySelector('.body .row .num')?.textContent?.trim()).toMatch(/^49\d\d$/);
    // A jump (scrubbing the scroll bar) waits for the list to settle before asking.
    const library = TestBed.inject(MusicLibrary) as WantingLibrary;
    expect(library.wanted.some(w => w.includes(tracks[5000]))).toBe(false);
    await new Promise(r => setTimeout(r, 700));
    expect(library.wanted.at(-1)).toContain(tracks[5000]);
  });
});

describe('TrackTable rows', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [TrackTable],
      providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: DummyLibrary }],
    });
  });

  it('play on a double-click, not a single click', async () => {
    const tracks = Array.from({ length: 20 }, (_, i) => track(i));
    const state = TestBed.inject(PlaybackState);
    const played: Track[] = [];
    state.playClicked = (t: Track) => void played.push(t);
    state.selectedId.set('small');
    const fixture = TestBed.createComponent(TrackTable);
    fixture.componentRef.setInput('tracks', tracks);
    await fixture.whenStable();
    const row = (fixture.nativeElement as HTMLElement).querySelectorAll('.body .row')[3] as HTMLElement;

    row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(played).toEqual([]);
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(played).toEqual([tracks[3]]);
  });
});
