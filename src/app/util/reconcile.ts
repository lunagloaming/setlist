/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { isPending, Track } from '../models/track';

/**
 * A playlist just refetched (`fresh`, pending where pages weren't fetched), made from the copy we
 * held (`old`): each fetched track that we already held keeps its very object (so the playing
 * entry, the rows on screen and the scroll position stay put), matched copy by copy in order, so
 * a track that is in twice keeps both. One re-added since (a new added-at) gets a fresh object
 * with the new date, and one that has become (un)available a fresh one saying so. Tracks new to us, and pending entries, are taken as they come.
 */
export function reconcile(old: Track[], fresh: Track[]): Track[] {
  const byId = new Map<string, Track[]>();
  for (const t of old) {
    if (isPending(t)) continue;
    const copies = byId.get(t.id);
    if (copies) copies.push(t); else byId.set(t.id, [t]);
  }
  return fresh.map(t => {
    if (isPending(t)) return t;
    const kept = byId.get(t.id)?.shift();
    if (!kept) return t;
    const sameDate = kept.addedAt === t.addedAt || t.addedAt === undefined;
    if (sameDate && kept.unavailable === t.unavailable) return kept;
    return { ...kept, addedAt: t.addedAt ?? kept.addedAt, unavailable: t.unavailable };
  });
}
