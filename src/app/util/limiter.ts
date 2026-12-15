/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * Runs at most `max` tasks at once; the rest wait in line. An urgent task (rows the user is
 * looking at) goes to the front of the line, ahead of bulk work such as loading a whole playlist.
 */
export class Limiter {
  private running = 0;
  private readonly line: (() => void)[] = [];

  constructor(private readonly max: number) {}

  run<T>(task: () => Promise<T>, urgent = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        task().then(resolve, reject).finally(() => {
          this.running--;
          this.line.shift()?.();
        });
      };
      if (this.running < this.max) start();
      else if (urgent) this.line.unshift(start);
      else this.line.push(start);
    });
  }
}
