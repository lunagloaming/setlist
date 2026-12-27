/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { appConfig } from '../app.config';
import { DummyLibrary } from '../services/dummy-library';
import { MusicLibrary } from '../services/music-library';
import { Toasts } from '../services/toasts';
import { Sidebar } from './sidebar';

describe('Sidebar search', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Sidebar],
      providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: DummyLibrary }],
    });
  });

  async function typed(text: string) {
    const fixture = TestBed.createComponent(Sidebar);
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const box = el.querySelector('input[type=search]') as HTMLInputElement;
    box.focus();
    box.value = text;
    box.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    return { el, box, fixture };
  }

  it('× clears the search and leaves the box', async () => {
    const { el, box, fixture } = await typed('road');
    (el.querySelector('button.clear') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(box.value).toBe('');
    expect(document.activeElement).not.toBe(box);
    expect(el.querySelector('button.clear')).toBeNull(); // shown only while there is text
    fixture.nativeElement.remove();
  });

  it('Esc does the same', async () => {
    const { box, fixture } = await typed('road');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(box.value).toBe('');
    expect(document.activeElement).not.toBe(box);
    fixture.nativeElement.remove();
  });
});

describe('Sidebar new playlist', () => {
  let library: DummyLibrary;
  const ids = () => library.targets().map(p => p.id);

  async function clickNew(name: string | null, editing = false) {
    vi.spyOn(window, 'prompt').mockReturnValue(name);
    const fixture = TestBed.createComponent(Sidebar);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    if (editing) (el.querySelector('.edit') as HTMLElement).click();
    (el.querySelector('.new') as HTMLElement).click();
    await new Promise(r => setTimeout(r));
    await fixture.whenStable();
    return el;
  }

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [Sidebar],
      providers: [...appConfig.providers!, { provide: MusicLibrary, useClass: DummyLibrary }],
    });
    library = TestBed.inject(MusicLibrary) as DummyLibrary;
  });
  afterEach(() => vi.restoreAllMocks());

  for (const editing of [false, true]) {
    it(`makes it favourite 7 and moves the rest down${editing ? ', also while editing' : ''}`, async () => {
      const before = ids();
      expect(before.length).toBeGreaterThan(6);
      const el = await clickNew('  Night drive ', editing);
      expect(library.targets()[6].name).toBe('Night drive');
      expect(ids().filter((_, i) => i !== 6)).toEqual(before);
      expect(el.querySelectorAll('.fav')[6].textContent).toContain('Night drive');
    });
  }

  it('puts it last when there are fewer than six favourites', async () => {
    library.setFavourites(ids().slice(0, 2));
    await clickNew('Night drive');
    expect(library.targets().map(p => p.name).indexOf('Night drive')).toBe(2);
  });

  it('does nothing without a name, and changes nothing if Spotify refuses', async () => {
    const before = ids();
    const create = vi.spyOn(library, 'createPlaylist').mockRejectedValue(new Error('no'));
    await clickNew(null);
    await clickNew('  ');
    expect(create).not.toHaveBeenCalled();
    const el = await clickNew('Night drive');
    expect(create).toHaveBeenCalledWith('Night drive');
    expect(ids()).toEqual(before);
    expect(TestBed.inject(Toasts).items()[0].text).toContain('Night drive');
    expect((el.querySelector('.new') as HTMLButtonElement).disabled).toBe(false);
  });
});
