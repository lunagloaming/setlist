/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/// <reference lib="webworker" />
import { reorderMoves } from '../util/emotionify';
import { installWorkerLog } from '../util/remote-log';

installWorkerLog('moves worker');

/** Works out the moves for a big re-sort off the main thread (it takes time for thousands of tracks). */
addEventListener('message', ({ data }: MessageEvent<number[]>) => postMessage(reorderMoves(data)));
