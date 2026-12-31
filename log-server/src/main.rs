// Copyright © 2026 Luna Gloaming
// SPDX-License-Identifier: LGPL-3.0-or-later
//! Setlist's diagnostic log: takes batches of events from the browser (src/app/util/remote-log.ts)
//! and appends them to one JSON-lines file per day (UTC), `setlist-YYYY-MM-DD.jsonl`.
//!
//!   POST /api/log   {"session": id, "version": build, "entries": [{"t": ms, "kind": ..., ...}]}
//!   GET  /health    "ok"
//!
//! There is no sign-in (a failed sign-in is one of the things to log), so everything is limited:
//! request size and rate, entry size, bytes per day, and days kept.
//!
//! Configured by environment variables:
//!   SETLIST_LOG_DIR      where the files go (default: $STATE_DIRECTORY, else ./logs)
//!   SETLIST_LOG_PORT     port to listen on, on 127.0.0.1 only (default 8103)
//!   SETLIST_LOG_ORIGIN   accept only pages of this origin, e.g. https://example.org (default: any)

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{env, fs, thread};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BODY: usize = 256 * 1024;
const MAX_ENTRY: usize = 8 * 1024;
const MAX_DAY: u64 = 50 * 1024 * 1024;
const KEEP_DAYS: usize = 30;
/// Most requests accepted per RATE_WINDOW, from everyone together.
const RATE_MAX: u32 = 300;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const WORKERS: usize = 2;
/// Session and version are short ids; anything longer is cut.
const MAX_ID: usize = 64;

struct State {
    dir: PathBuf,
    origin: Option<String>,
    /// Start of the current rate window, and requests in it.
    rate: Mutex<(Instant, u32)>,
    /// Held while writing a file.
    write: Mutex<()>,
}

/// Year, month, day from days since 1970-01-01 (Howard Hinnant's civil_from_days).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// ISO time (UTC) from milliseconds since 1970.
fn iso(ms: i64) -> String {
    let (y, m, d) = civil(ms.div_euclid(86_400_000));
    let s = ms.rem_euclid(86_400_000) / 1000;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", s / 3600, s / 60 % 60, s % 60, ms.rem_euclid(1000))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn is_log_name(name: &str) -> bool {
    name.strip_prefix("setlist-").and_then(|n| n.strip_suffix(".jsonl")).is_some_and(|d| d.len() == 10)
}

/// The lines to store for a request body; None if it isn't a batch of entries.
fn lines_of(body: &[u8], received: &str) -> Option<String> {
    let batch: Value = serde_json::from_slice(body).ok()?;
    let entries = batch.get("entries")?.as_array()?;
    let id = |k: &str| batch.get(k).and_then(Value::as_str).unwrap_or("").chars().take(MAX_ID).collect::<String>();
    let (session, version) = (id("session"), id("version"));
    let mut out = String::new();
    if let Some(n) = batch.get("dropped").and_then(Value::as_u64) {
        out += &json!({ "at": received, "session": session, "kind": "dropped", "count": n }).to_string();
        out.push('\n');
    }
    for e in entries {
        let mut e = e.as_object()?.clone();
        // The browser's clock, readable; `received` tells if that clock is wrong or the entry came late.
        if let Some(t) = e.remove("t").and_then(|t| t.as_i64()).filter(|t| (0..=4_102_444_800_000).contains(t)) {
            e.insert("at".into(), iso(t).into());
        }
        e.insert("received".into(), received.into());
        e.insert("session".into(), session.clone().into());
        e.insert("version".into(), version.clone().into());
        let kind = e.get("kind").cloned();
        let mut line = Value::Object(e).to_string();
        if line.len() > MAX_ENTRY {
            line = json!({ "received": received, "session": session, "kind": kind.filter(|k| k.to_string().len() < 100),
                "tooLong": line.len() }).to_string();
        }
        out += &line;
        out.push('\n');
    }
    Some(out)
}

/// Append to today's file; a new day's first write also removes the oldest files.
fn store(dir: &Path, day: &str, lines: &str) -> std::io::Result<bool> {
    let path = dir.join(format!("setlist-{day}.jsonl"));
    match fs::metadata(&path) {
        Ok(m) if m.len() + lines.len() as u64 > MAX_DAY => return Ok(false),
        Ok(_) => {}
        Err(_) => {
            let mut old: Vec<PathBuf> = fs::read_dir(dir)?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(is_log_name))
                .collect();
            old.sort();
            for p in &old[..old.len().saturating_sub(KEEP_DAYS - 1)] {
                let _ = fs::remove_file(p);
            }
        }
    }
    fs::OpenOptions::new().create(true).append(true).open(&path)?.write_all(lines.as_bytes())?;
    Ok(true)
}

fn reply(req: Request, code: u16, text: &str) {
    let plain = Header::from_bytes(&b"Content-Type"[..], &b"text/plain"[..]).expect("valid header");
    let _ = req.respond(Response::from_string(text).with_status_code(code).with_header(plain));
}

fn handle(st: &State, mut req: Request) {
    let path = req.url().split('?').next().unwrap_or("").to_owned();
    match (req.method(), path.as_str()) {
        (Method::Get, "/health") => return reply(req, 200, "ok"),
        (Method::Post, "/api/log") => {}
        _ => return reply(req, 404, "Not found"),
    }
    if let Some(want) = &st.origin {
        if !req.headers().iter().any(|h| h.field.equiv("Origin") && h.value.as_str() == want) {
            return reply(req, 403, "Not from here");
        }
    }
    {
        let mut rate = st.rate.lock().unwrap();
        if rate.0.elapsed() > RATE_WINDOW {
            *rate = (Instant::now(), 0);
        }
        rate.1 += 1;
        if rate.1 > RATE_MAX {
            drop(rate);
            return reply(req, 429, "Too many");
        }
    }
    let mut body = Vec::new();
    if req.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut body).is_err() || body.len() > MAX_BODY {
        return reply(req, 413, "Too large");
    }
    let received = iso(now_ms());
    let Some(lines) = lines_of(&body, &received) else { return reply(req, 400, "Not a batch of log entries") };
    let stored = {
        let _one = st.write.lock().unwrap();
        store(&st.dir, &received[..10], &lines)
    };
    match stored {
        Ok(true) => reply(req, 204, ""),
        Ok(false) => reply(req, 429, "Enough for today"),
        Err(e) => {
            eprintln!("could not write the log: {e}");
            reply(req, 500, "Could not store it");
        }
    }
}

fn main() {
    let dir = env::var_os("SETLIST_LOG_DIR")
        .or_else(|| env::var_os("STATE_DIRECTORY"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("logs"));
    let port: u16 = env::var("SETLIST_LOG_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8103);
    fs::create_dir_all(&dir).expect("log directory");
    let server = Arc::new(Server::http(("127.0.0.1", port)).expect("listen"));
    let st = Arc::new(State {
        dir,
        origin: env::var("SETLIST_LOG_ORIGIN").ok().filter(|o| !o.is_empty()),
        rate: Mutex::new((Instant::now(), 0)),
        write: Mutex::new(()),
    });
    eprintln!("setlist-log listening on 127.0.0.1:{port}");
    let workers: Vec<_> = (0..WORKERS)
        .map(|_| {
            let (server, st) = (Arc::clone(&server), Arc::clone(&st));
            thread::spawn(move || while let Ok(req) = server.recv() { handle(&st, req) })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(951_782_400_123), "2000-02-29T00:00:00.123Z");
    }

    #[test]
    fn one_line_per_entry() {
        let body = br#"{"session":"s","version":"v","entries":[{"t":0,"kind":"warn","text":"a\nb"},{"t":1,"kind":"http","status":502}]}"#;
        let out = lines_of(body, "R").unwrap();
        let lines: Vec<Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["text"], "a\nb");
        assert_eq!(lines[1]["at"], "1970-01-01T00:00:00.001Z");
        assert_eq!(lines[1]["session"], "s");
    }

    #[test]
    fn refuses_what_is_not_a_batch() {
        assert!(lines_of(b"hello", "R").is_none());
        assert!(lines_of(br#"{"entries":[1]}"#, "R").is_none());
        assert!(lines_of(br#"{"entries":"x"}"#, "R").is_none());
    }

    #[test]
    fn long_entries_are_cut() {
        let body = json!({ "entries": [{ "kind": "warn", "text": "x".repeat(MAX_ENTRY) }] }).to_string();
        assert!(lines_of(body.as_bytes(), "R").unwrap().len() < 300);
    }
}
