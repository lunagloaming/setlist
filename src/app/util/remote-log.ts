/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * Diagnostic log: what goes wrong in this browser (failed Spotify requests, sign-in trouble, player
 * events, presses of buttons, warnings and errors), sent in small batches to `api/log` on the site's own address (see
 * log-server/). It stops by itself where there is no such service. Never logged: tokens, request
 * headers and bodies, answers to requests that worked, names of playlists and songs on buttons.
 */

import { watchPresses } from './press-log';

/** One logged event. `t` is when (epoch ms), `kind` what sort; the rest depends on the kind. */
export type LogEntry = { t: number; kind: string } & Record<string, unknown>;

/** Entries go out this long after the first unsent one, so that a burst makes one request. */
const FLUSH_MS = 3_000;
/** After a failed send. */
const RETRY_MS = 30_000;
/** Successful requests are only counted; the counts are logged this often. */
const COUNTS_MS = 60_000;
/** Unsent entries kept while the service can't be reached; the oldest go first. */
const MAX_WAITING = 500;
/** Browsers refuse more than 64 KiB in a request that may outlive the page. */
const MAX_BATCH_CHARS = 30_000;
const MAX_TEXT = 1_000;
/** A request slower than this is logged even if it worked. */
const SLOW_MS = 10_000;
const WORKER_MESSAGE = 'setlist-log';

type Sink = (e: LogEntry) => void;
let sink: Sink | null = null;

/** Log an event. Does nothing unless a log was installed (so not in tests or on a dev server). */
export function logEvent(kind: string, data: Record<string, unknown> = {}): void {
  sink?.({ t: Date.now(), kind, ...data });
}

/** Text without anything that could be a sign-in secret, and not too long. */
export function redact(text: string): string {
  return text
    .replace(/Bearer\s+[\w.~+/=-]+/gi, 'Bearer …')
    .replace(/((?:access_token|refresh_token|code_verifier|code|state)["']?\s*[=:]\s*["']?)[\w.~+/=-]+/gi, '$1…')
    .slice(0, MAX_TEXT);
}

/** A request address for the log: long id lists shortened, nothing secret. */
export function logUrl(url: string): string {
  return redact(url.replace(/([?&]ids=)([^&]*)/, (_, k: string, ids: string) => `${k}(${ids.split(',').length})`));
}

/** The kind of request, for counting: `GET /v1/playlists/:id/items`. */
export function route(method: string, url: string): string {
  const u = new URL(url);
  return `${method} ${u.pathname.replace(/\/playlists\/[^/]+/, '/playlists/:id')}`;
}

function describe(v: unknown): string {
  if (v instanceof Error) return `${v.name}: ${v.message}\n${(v.stack ?? '').split('\n').slice(0, 6).join('\n')}`;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Log failed requests, console warnings and errors, and uncaught errors of this page or worker. */
function watch(where: string): void {
  const counts = new Map<string, number>();
  setInterval(() => {
    if (!counts.size) return;
    logEvent('requests', { where, ok: Object.fromEntries(counts) });
    counts.clear();
  }, COUNTS_MS);

  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href).href;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const started = Date.now();
    try {
      const res = await realFetch(input, init);
      const ms = Date.now() - started;
      if (res.ok) {
        const r = route(method, url);
        counts.set(r, (counts.get(r) ?? 0) + 1);
        if (ms > SLOW_MS) logEvent('slow', { where, method, url: logUrl(url), ms });
      } else {
        // A copy is read, so the caller still gets the whole answer; and without making it wait.
        const entry = { where, method, url: logUrl(url), status: res.status, ms, retryAfter: res.headers.get('Retry-After') };
        res.clone().text().then(
          body => logEvent('http', { ...entry, body: redact(body) }),
          () => logEvent('http', entry),
        );
      }
      return res;
    } catch (err) {
      // An abort is our own doing (a worker leaving a playlist for one on screen).
      if ((err as Error)?.name !== 'AbortError') {
        logEvent('network', { where, method, url: logUrl(url), ms: Date.now() - started, online: navigator.onLine, error: String(err) });
      }
      throw err;
    }
  };

  for (const level of ['warn', 'error'] as const) {
    const real = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      real(...args);
      logEvent(level, { where, text: redact(args.map(describe).join(' ')) });
    };
  }
  addEventListener('error', e => logEvent('uncaught', { where, text: redact(describe((e as ErrorEvent).error ?? (e as ErrorEvent).message)) }));
  addEventListener('unhandledrejection', e => logEvent('rejection', { where, text: redact(describe((e as PromiseRejectionEvent).reason)) }));
}

/** In a web worker: hand entries to the page, which sends them (a worker may be ended at any time). */
export function installWorkerLog(name: string): void {
  if (sink || 'document' in globalThis) return;
  sink = entry => postMessage({ type: WORKER_MESSAGE, entry });
  watch(name);
}

/** On the page: collect entries, the workers' too, and send them to the service. */
export function installLog(): void {
  if (sink || location.hostname === '127.0.0.1' || location.hostname === 'localhost') return;
  const endpoint = new URL('api/log', document.baseURI).href;
  const session = crypto.randomUUID();
  const version = /main-(\w+)\.js/.exec(document.querySelector<HTMLScriptElement>('script[src*="main-"]')?.src ?? '')?.[1] ?? '';
  const realFetch = globalThis.fetch.bind(globalThis);
  let waiting: LogEntry[] = [];
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let off = false;

  const schedule = (ms: number) => { timer ??= setTimeout(() => { timer = undefined; void send(); }, ms); };

  /** The next batch, taken off the line. */
  const take = (): LogEntry[] => {
    let chars = 0, n = 0;
    while (n < waiting.length && (chars += JSON.stringify(waiting[n]).length) <= MAX_BATCH_CHARS) n++;
    return waiting.splice(0, Math.max(1, n));
  };
  const bodyOf = (entries: LogEntry[]) => JSON.stringify({ session, version, ...(dropped && { dropped }), entries });

  const send = async (): Promise<void> => {
    while (waiting.length && !off) {
      const batch = take();
      try {
        const res = await realFetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: bodyOf(batch), keepalive: true,
        });
        if ([403, 404, 405, 501].includes(res.status)) { // nobody collects logs here
          off = true;
          waiting = [];
        } else if (res.status >= 500 || res.status === 429) {
          throw new Error(String(res.status));
        } else {
          dropped = 0;
        }
      } catch {
        waiting = [...batch, ...waiting].slice(-MAX_WAITING);
        schedule(RETRY_MS);
        return;
      }
    }
  };

  sink = entry => {
    if (off) return;
    waiting.push(entry);
    if (waiting.length > MAX_WAITING) { waiting.shift(); dropped++; }
    schedule(FLUSH_MS);
  };

  // Leaving (also to Spotify's sign-in page) or going to the background: send what is left now.
  const leave = () => {
    while (waiting.length && !off) {
      const batch = take();
      if (navigator.sendBeacon(endpoint, new Blob([bodyOf(batch)], { type: 'application/json' }))) continue;
      waiting = [...batch, ...waiting];
      return;
    }
  };
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    logEvent('page', { visible: document.visibilityState });
    if (document.visibilityState === 'hidden') leave();
  });
  for (const event of ['online', 'offline']) addEventListener(event, () => logEvent('page', { event }));

  // Entries from workers come as messages; take them out before the code that made the worker sees them.
  const RealWorker = globalThis.Worker;
  globalThis.Worker = class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', e => {
        if (e.data?.type !== WORKER_MESSAGE) return;
        e.stopImmediatePropagation();
        sink?.(e.data.entry);
      });
    }
  };

  watch('page');
  watchPresses(document, e => logEvent('press', e));
  logEvent('start', { agent: navigator.userAgent, width: innerWidth, height: innerHeight, online: navigator.onLine });
}
