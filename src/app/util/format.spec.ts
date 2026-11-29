/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { formatClock, formatTotal, matchesFilter } from './format';

describe('format helpers', () => {
  it('formats clock times', () => {
    expect(formatClock(187)).toBe('3:07');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-4)).toBe('0:00');
  });
  it('formats totals', () => {
    expect(formatTotal(7740)).toBe('2 hr 9 min');
    expect(formatTotal(780)).toBe('13 min');
    expect(formatTotal(0)).toBe('0 min');
  });
  it('filters case-insensitively', () => {
    expect(matchesFilter('New Dance Pop', 'dance')).toBe(true);
    expect(matchesFilter('New Dance Pop', '  ')).toBe(true);
    expect(matchesFilter('New Dance Pop', 'rock')).toBe(false);
  });
});
