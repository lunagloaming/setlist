/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { appConfig } from '../app.config';
import { DummyLibrary } from '../services/dummy-library';
import { MusicLibrary } from '../services/music-library';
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
