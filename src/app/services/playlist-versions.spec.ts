/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { PlaylistVersions } from './playlist-versions';

describe('PlaylistVersions', () => {
  let v: PlaylistVersions;
  const list = (...entries: [string, string][]) => entries.map(([id, snapshotId]) => ({ id, snapshotId }));
  beforeEach(() => {
    v = new PlaylistVersions();
    v.adoptAll(list(['p', 's1'], ['q', 't1']));
  });

  it("takes over Spotify's list, playlists gone and changed included", () => {
    v.adoptAll(list(['p', 's2']));
    expect([...v.all()]).toEqual([['p', 's2']]);
  });

  it('does not go back to a version from before our own edits, however late Spotify reports it', () => {
    v.edited('p', 's2');
    v.edited('p', 's3');
    for (const late of ['s1', 's2']) {
      expect(v.isPast('p', late)).toBe(true);
      v.adoptAll(list(['p', late], ['q', 't1']));
      expect(v.get('p')).toBe('s3');
    }
    expect(v.isPast('q', 's1')).toBe(false);
    v.adoptAll(list(['p', 's4']));
    expect(v.get('p')).toBe('s4');
  });

  it('does not count an edit that changed nothing as moving on', () => {
    v.edited('p', 's1');
    expect(v.isPast('p', 's1')).toBe(false);
  });

  it('takes nothing over while an edit is under way, until the last one is done, even if it fails', async () => {
    let finish!: () => void, fail!: (e: Error) => void;
    const one = v.during('p', () => new Promise<void>(r => (finish = r)));
    const two = v.during('p', () => new Promise<void>((_, r) => (fail = r)));
    v.adoptAll(list(['p', 's9'], ['q', 't2']));
    expect([v.get('p'), v.get('q')]).toEqual(['s1', 't2']);
    finish();
    await one;
    expect(v.isEditing('p')).toBe(true);
    fail(new Error('no'));
    await expect(two).rejects.toThrow('no');
    expect(v.isEditing('p')).toBe(false);
    v.adoptAll(list(['p', 's9']));
    expect(v.get('p')).toBe('s9');
  });

  it('adds a playlist first seen during its own edit', async () => {
    await v.during('new', async () => v.adoptAll(list(['new', 'n1'])));
    expect(v.get('new')).toBe('n1');
  });
});
