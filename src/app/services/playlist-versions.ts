/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * Which version (Spotify's snapshot_id) of each playlist our copy is, and whether one that Spotify
 * reports is news. It need not be, as we edit playlists ourselves:
 *  - Just after an edit, Spotify can still report the version from before it. Taking that as news
 *    would bring back the old track list.
 *  - During an edit, Spotify may have made it already while its answer is still coming. A list read
 *    meanwhile can hold it, and applying the edit to that list would make it twice. So nothing read
 *    from Spotify replaces a playlist's copy until its edits are done.
 */
export class PlaylistVersions {
  private readonly held = new Map<string, string>();
  /** Versions our own edits have replaced. */
  private readonly past = new Map<string, Set<string>>();
  /** Edits of ours under way, by playlist: how many. */
  private readonly edits = new Map<string, number>();

  /** The version we hold, or undefined for a playlist we don't know. */
  get(id: string): string | undefined {
    return this.held.get(id);
  }

  has(id: string): boolean {
    return this.held.has(id);
  }

  all(): ReadonlyMap<string, string> {
    return this.held;
  }

  /** Take over a version from Spotify. */
  adopt(id: string, version: string): void {
    this.held.set(id, version);
  }

  /** The playlist list as Spotify gives it: the playlists there are, with their versions where those are news. */
  adoptAll(list: Iterable<{ id: string; snapshotId: string }>): void {
    const before = new Map(this.held);
    this.held.clear();
    for (const { id, snapshotId } of list) {
      const ours = before.get(id);
      this.held.set(id, ours && (this.isPast(id, snapshotId) || this.isEditing(id)) ? ours : snapshotId);
    }
  }

  /** An edit of ours turned version `from` into `to`. */
  replaced(id: string, from: string | undefined, to: string): void {
    if (!from || from === to) return;
    const set = this.past.get(id) ?? new Set<string>();
    set.add(from);
    this.past.set(id, set);
  }

  /** An edit of ours turned the version we hold into this one. */
  edited(id: string, version: string): void {
    this.replaced(id, this.held.get(id), version);
    this.held.set(id, version);
  }

  /** We have moved past this version with an edit of our own. */
  isPast(id: string, version: string): boolean {
    return this.past.get(id)?.has(version) ?? false;
  }

  isEditing(id: string): boolean {
    return this.edits.has(id);
  }

  /** Run an edit; until it is done (or failed), isEditing() holds. */
  async during<T>(id: string, edit: () => Promise<T>): Promise<T> {
    this.edits.set(id, (this.edits.get(id) ?? 0) + 1);
    try {
      return await edit();
    } finally {
      const left = this.edits.get(id)! - 1;
      if (left) this.edits.set(id, left); else this.edits.delete(id);
    }
  }
}
