/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Limiter } from './limiter';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
}

describe('Limiter', () => {
  it('runs at most max at once, and urgent tasks jump the line', async () => {
    const limiter = new Limiter(2);
    const started: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const task = (name: string, urgent = false) => {
      const d = deferred();
      gates.set(name, d);
      return limiter.run(async () => { started.push(name); await d.promise; }, urgent);
    };
    const all = [task('a'), task('b'), task('c'), task('d'), task('e', true)];
    await Promise.resolve();
    expect(started).toEqual(['a', 'b']);
    gates.get('a')!.resolve();
    await new Promise(r => setTimeout(r));
    expect(started).toEqual(['a', 'b', 'e']);
    for (const g of gates.values()) g.resolve();
    await new Promise(r => setTimeout(r));
    for (const g of gates.values()) g.resolve();
    await Promise.all(all);
    expect(started).toEqual(['a', 'b', 'e', 'c', 'd']);
  });

  it('passes on failures without stalling the line', async () => {
    const limiter = new Limiter(1);
    const failed = limiter.run(async () => { throw new Error('no'); });
    const next = limiter.run(async () => 'yes');
    await expect(failed).rejects.toThrow('no');
    await expect(next).resolves.toBe('yes');
  });
});
