/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { retryDelaySec } from './retry';

const limited = (headers: Record<string, string> = {}) => new Response(null, { status: 429, headers });

describe('retryDelaySec', () => {
  it('uses Retry-After when it can be read', () => {
    expect(retryDelaySec(limited({ 'Retry-After': '7' }), 3)).toBe(7);
  });

  it('backs off exponentially when the header is missing or unusable', () => {
    const noJitter = () => 0;
    expect([0, 1, 2, 3].map(n => retryDelaySec(limited(), n, 2, noJitter))).toEqual([2, 4, 8, 16]);
    expect(retryDelaySec(limited({ 'Retry-After': 'soon' }), 1, 2, noJitter)).toBe(4);
    expect(retryDelaySec(limited({ 'Retry-After': '0' }), 0, 1, noJitter)).toBe(1);
  });

  it('adds at most 25% jitter', () => {
    expect(retryDelaySec(limited(), 2, 2, () => 0.999)).toBeLessThan(10);
    expect(retryDelaySec(limited(), 2, 2, () => 0.999)).toBeGreaterThan(8);
  });
});
