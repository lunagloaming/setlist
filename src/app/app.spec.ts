/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { By } from '@angular/platform-browser';
import { SOURCES } from './data/dummy-data';
import { Sidebar } from './components/sidebar';
import { appConfig } from './app.config';
import { MusicLibrary } from './services/music-library';
import { DummyLibrary } from './services/dummy-library';
import { TrackActions } from './services/track-actions';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [App], providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: DummyLibrary }] }).compileComponents();
  });

  it('should create the app', () => {
    expect(TestBed.createComponent(App).componentInstance).toBeTruthy();
  });

  it('renders targets and a library search', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('.targets app-playlist-row').length).toBe(7);
    expect(el.querySelector('input[placeholder="Search playlists"]')).toBeTruthy();
  });

  it('edit mode stages favourite changes and commits on done', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const click = async (e: Element | null) => { (e as HTMLElement).click(); fixture.detectChanges(); await fixture.whenStable(); };
    const count = () => el.querySelectorAll('.targets app-playlist-row').length;

    await click(el.querySelector('.edit'));
    expect(el.querySelector('.edit')?.textContent?.trim()).toBe('done');
    await click(el.querySelector('.targets .act'));
    await click(el.querySelector('.sources .act'));
    expect(count()).toBe(7);
    await click(el.querySelector('.targets .act'));
    expect(count()).toBe(6);
    await click(el.querySelector('.edit'));
    expect(el.querySelector('.edit')?.textContent?.trim()).toBe('edit');
    expect(el.querySelectorAll('.act').length).toBe(0);
    expect(count()).toBe(6);
  });

  it('deletes the playing track on Delete or Backspace, but not while typing', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    document.body.append(el); // so key presses reach the document and window
    const del = vi.spyOn(TestBed.inject(TrackActions), 'delete').mockResolvedValue();
    const press = (on: Element, key: string) => on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press(el, 'Delete');
    press(el, 'Backspace');
    expect(del).toHaveBeenCalledTimes(2);
    press(el.querySelector('input')!, 'Backspace');
    expect(del).toHaveBeenCalledTimes(2);
  });

  it('lists the library latest-modified first', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const shown = [...el.querySelectorAll('.sources .title')].map(e => e.textContent?.trim());
    const expected = [...SOURCES].sort((a, b) => b.modified!.localeCompare(a.modified!)).map(p => p.name);
    expect(shown).toEqual(expected);
  });

  it('reorders favourites in edit mode and commits on done', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const sidebar = fixture.debugElement.query(By.directive(Sidebar)).componentInstance as any;
    const names = () => [...el.querySelectorAll('.targets .title')].map(e => e.textContent?.trim());
    const first = names()[0];
    expect(el.querySelector('.grip')).toBeNull();

    (el.querySelector('.edit') as HTMLElement).click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.grip').length).toBe(7);
    sidebar.reorder({ previousIndex: 0, currentIndex: 2 });
    fixture.detectChanges();
    expect(names()[2]).toBe(first);
    (el.querySelector('.edit') as HTMLElement).click();
    fixture.detectChanges();
    expect(names()[2]).toBe(first);
  });
});
