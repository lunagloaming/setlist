/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { forcedLayout } from './layout';

describe('forcedLayout', () => {
  it('reads ?mobile and ?desktop, wherever they are in the query', () => {
    expect(forcedLayout('?mobile')).toBe('mobile');
    expect(forcedLayout('?desktop')).toBe('desktop');
    expect(forcedLayout('?x=1&desktop')).toBe('desktop');
    expect(forcedLayout('?mobile&desktop')).toBe('mobile');
  });

  it('leaves anything else to the window', () => {
    expect(forcedLayout('')).toBeNull();
    expect(forcedLayout('?mobilefoo&code=desktop')).toBeNull();
  });
});
