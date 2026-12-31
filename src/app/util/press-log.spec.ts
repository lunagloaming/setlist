/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { watchPresses } from './press-log';

describe('press log', () => {
  const doc = document.implementation.createHTMLDocument();
  const seen: Record<string, unknown>[] = [];
  watchPresses(doc, e => seen.push(e));
  beforeEach(() => { seen.length = 0; });
  const show = (html: string) => { doc.body.innerHTML = html; return doc.body.firstElementChild!; };
  const names = () => seen.map(e => `${e['what']} ${e['control']}`);

  it('records presses of the playback buttons, on what is drawn in them too', () => {
    const pause = show('<button class="play" aria-label="Pause"><svg></svg></button>');
    pause.firstElementChild!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    pause.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    show('<button>Undo</button>').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(names()).toEqual(['down Pause', 'click Pause', 'click Undo']);
  });

  it('never records the name of a playlist or a song', () => {
    for (const html of ['<button class="fav" aria-label="Play this, 12 tracks">Play this</button>',
      '<button class="act add" aria-label="Secret name">+</button>', '<button>Secret name</button>']) {
      show(html).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    expect(names()).toEqual(['click favourite', 'click other (act)', 'click other (button)']);
  });

  it('records playback keys, but nothing typed', () => {
    const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press(show('<input>'), ' ');
    press(show('<p></p>'), 'q');
    press(show('<p></p>'), ' ');
    expect(names()).toEqual(['key Space']);
  });
});
