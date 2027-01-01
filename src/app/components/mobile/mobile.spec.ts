/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { appConfig } from '../../app.config';
import { TARGETS } from '../../data/dummy-data';
import { DummyLibrary } from '../../services/dummy-library';
import { MobilePrefs } from '../../services/mobile-prefs';
import { MusicLibrary } from '../../services/music-library';
import { PlaybackState } from '../../services/playback-state';
import { SpotifyPlayer } from '../../services/spotify-player';
import { TrackActions } from '../../services/track-actions';
import { signal } from '@angular/core';
import { Mobile } from './mobile';

const engine = {
  listen: () => {}, play: async () => {}, pause: async () => {}, resume: async () => {}, seek: async () => {},
  isLoaded: () => false, activate: () => {}, status: signal('ready'),
};

describe('Mobile', () => {
  let fixture: ComponentFixture<Mobile>;
  let el: HTMLElement;
  let sent: [number, boolean][];
  const settle = async () => { await new Promise(r => setTimeout(r)); fixture.detectChanges(); await fixture.whenStable(); };
  const favourites = () => [...el.querySelectorAll<HTMLButtonElement>('button.fav')];
  /** A finger on a button for `ms`, moving `dx` before it lifts. */
  const press = async (b: Element, ms = 50, dx = 0) => {
    const event = (type: string, at: number, x: number) => {
      const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 0, button: 0 });
      Object.defineProperty(e, 'timeStamp', { value: at });
      b.dispatchEvent(e);
    };
    event('pointerdown', 1000, 200);
    if (dx) event('pointermove', 1000 + ms / 2, 200 + dx);
    event('pointerup', 1000 + ms, 200 + dx);
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    history.replaceState(null, '', location.pathname);
    TestBed.configureTestingModule({
      imports: [Mobile],
      providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: DummyLibrary }, { provide: SpotifyPlayer, useValue: engine }],
    });
    sent = [];
    const actions = TestBed.inject(TrackActions);
    actions.send = async (n, copy) => void sent.push([n, copy]);
    fixture = TestBed.createComponent(Mobile);
    el = fixture.nativeElement;
    await settle();
  });

  it('shows the current playlist, and each favourite with its track count and running time', () => {
    expect(el.querySelector('header h1')?.textContent).toBe('Warehouse 21');
    expect(el.querySelector('header .list')?.textContent).toContain('39 tracks, ');
    expect(favourites().length).toBe(7);
    const foot = [...favourites()[0].querySelectorAll('.foot span')].map(s => s.textContent);
    expect(foot[0]).toBe('39');
    expect(foot[1]).toMatch(/^\d+h \d+m$/);
    expect([...favourites()[2].querySelectorAll('.foot span')].map(s => s.textContent)).toEqual(['0', '']);
  });

  it('moves on a tap, copies on a hold, and does neither on a swipe, which turns the page', async () => {
    await press(favourites()[1]);
    await press(favourites()[2], 600);
    expect(sent).toEqual([[2, false], [3, true]]);
    await press(favourites()[0], 100, -80);
    expect(sent.length).toBe(2);
    expect(el.querySelectorAll('.dots [aria-current=true]').length).toBe(1);
    expect(el.querySelectorAll('.dots button')[1].getAttribute('aria-current')).toBe('true');
  });

  it('swaps tap and hold on a double tap of the hint, back on another, and remembers it', async () => {
    const hint = () => el.querySelector<HTMLElement>('.hint')!;
    const text = () => hint().textContent!.trim();
    const tap = async (at: number) => {
      const e = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(e, 'timeStamp', { value: at });
      hint().dispatchEvent(e);
      await settle();
    };
    const saved = () => JSON.parse(localStorage.getItem('setlist.mobile')!).tapCopies;
    await tap(1000);
    await tap(2000); // too slow
    expect(text()).toBe('Tap to move, hold to copy');
    await tap(2200);
    expect(text()).toBe('Tap to copy, hold to move');
    expect([...hint().querySelectorAll('em')].map(e => e.textContent)).toEqual(['copy', 'move']);
    expect(favourites()[1].getAttribute('aria-label')).toMatch(/^Copy to .* \(hold to move\)/);
    expect(saved()).toBe(true);
    expect(TestBed.runInInjectionContext(() => new MobilePrefs()).tapCopies()).toBe(true);
    await press(favourites()[1]);
    await press(favourites()[2], 600);
    expect(sent).toEqual([[2, true], [3, false]]);
    await tap(2400); // a third quick tap starts a new pair
    expect(saved()).toBe(true);
    await tap(2600);
    expect(text()).toBe('Tap to move, hold to copy');
    expect(saved()).toBe(false);
  });

  it('goes back to the first page after a move, unless switched off, and never after a copy', async () => {
    const page = () => [...el.querySelectorAll('.dots button')].findIndex(d => d.getAttribute('aria-current') === 'true');
    const second = async () => { (el.querySelectorAll('.dots button')[1] as HTMLElement).click(); await settle(); };
    await second();
    await press(favourites()[6], 600);
    expect(page()).toBe(1);
    await press(favourites()[6]);
    expect(page()).toBe(0);
    TestBed.inject(MobilePrefs).backToFirst.set(false);
    await second();
    await press(favourites()[6]);
    expect(page()).toBe(1);
  });

  it('plays a playlist tapped in the sidebar and closes it; while editing, a tap plays nothing', async () => {
    const state = TestBed.inject(PlaybackState);
    const aside = el.querySelector('aside')!;
    const rows = () => [...aside.querySelectorAll<HTMLElement>('.targets app-playlist-row')];
    (el.querySelector('header .icon') as HTMLElement).click();
    await settle();
    expect(aside.hasAttribute('inert')).toBe(false);

    (aside.querySelector('.edit') as HTMLElement).click();
    await settle();
    rows()[1].click();
    await settle();
    expect(state.current()).toBeNull();
    (aside.querySelector('.edit') as HTMLElement).click();
    await settle();

    rows()[1].click();
    await settle();
    expect(aside.hasAttribute('inert')).toBe(true);
    expect(state.playingFrom).toBe('tg2');
    expect(state.current()?.id).toBe(TARGETS[1].trackIds[0]);
    expect(el.querySelector('.place')?.textContent).toBe('Track 1 of 29');
    expect(el.querySelector('header h1')?.textContent).toBe('Casbah');
  });

  it('starts the playing playlist over when it is chosen again', async () => {
    const state = TestBed.inject(PlaybackState);
    await state.startPlaylist('tg2');
    state.next();
    await settle();
    expect(state.current()?.id).toBe(TARGETS[1].trackIds[1]);
    (el.querySelector('header button[aria-label=Playlists]') as HTMLElement).click();
    await settle();
    el.querySelectorAll<HTMLElement>('aside app-playlist-row')[1].click();
    await settle();
    expect(state.playingFrom).toBe('tg2');
    expect(state.current()?.id).toBe(TARGETS[1].trackIds[0]);
    expect(state.position()).toBe(0);
  });

  it('keeps the play queue in step with the open playlist, with no track table to do it', async () => {
    const state = TestBed.inject(PlaybackState);
    await state.startPlaylist('tg2');
    await settle();
    const p = state.selected()!;
    state.selected.set({ ...p, tracks: p.tracks.slice(0, 5) });
    await settle();
    expect(state.queue().length).toBe(5);
  });
});
