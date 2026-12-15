// Copyright © 2026 Luna Gloaming
// SPDX-License-Identifier: LGPL-3.0-or-later
//! Setlist's cloud backup: keeps one small compressed backup per Spotify account.
//!
//! Setlist sends its backup (gzipped JSON, made in the browser) with the user's own Spotify access
//! token. The server asks Spotify whose token it is (GET /v1/me) and files the backup under a hash
//! of that account id, so no other login is needed and nobody can read or overwrite someone
//! else's. The token itself is never stored or logged. The last KEEP backups are kept; GET returns
//! the newest.
//!
//!   GET  /api/backup        the newest backup (application/gzip), 404 if none
//!   GET  /api/backup/info   {"savedAt": ISO, "bytes": n} of the newest, 404 if none
//!   PUT  /api/backup        store the request body (gzip) as the newest backup
//!
//! Configured by environment variables:
//!   SETLIST_BACKUP_DIR   where backups go (default: $STATE_DIRECTORY, else ./backups)
//!   SETLIST_BACKUP_PORT  port to listen on, on 127.0.0.1 only (default 8084)

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{env, fs, thread};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const KEEP: usize = 10;
/// Least time between two backups of one account.
const MIN_PUT_INTERVAL: Duration = Duration::from_secs(5);
/// How long a token's owner is remembered (Spotify tokens last an hour).
const TOKEN_TTL: Duration = Duration::from_secs(600);
const WORKERS: usize = 4;
/// Most a backup may unpack to (a check against gzip bombs; real ones are well under 10 MB).
const MAX_UNPACKED: u64 = 128 * 1024 * 1024;

struct State {
    root: PathBuf,
    agent: ureq::Agent,
    /// sha256(token) -> (account key, expiry)
    owners: Mutex<HashMap<String, (String, Instant)>>,
    last_put: Mutex<HashMap<String, Instant>>,
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

enum Owner {
    Account(String),
    Rejected,
    Unreachable,
}

/// The account key (a hash of the Spotify user id) of this token, as Spotify says.
fn owner_of(st: &State, token: &str) -> Owner {
    let tkey = sha256_hex(token);
    let now = Instant::now();
    if let Some((key, exp)) = st.owners.lock().unwrap().get(&tkey) {
        if *exp > now {
            return Owner::Account(key.clone());
        }
    }
    let reply = st.agent.get("https://api.spotify.com/v1/me").set("Authorization", &format!("Bearer {token}")).call();
    let uid = match reply {
        Ok(res) => match res.into_json::<serde_json::Value>() {
            Ok(v) => v.get("id").and_then(|id| id.as_str()).map(str::to_owned),
            Err(_) => return Owner::Unreachable,
        },
        Err(ureq::Error::Status(401 | 403, _)) => return Owner::Rejected,
        Err(_) => return Owner::Unreachable,
    };
    let Some(uid) = uid.filter(|u| !u.is_empty()) else { return Owner::Rejected };
    let key = sha256_hex(&format!("setlist:{uid}"))[..32].to_owned();
    let mut owners = st.owners.lock().unwrap();
    owners.retain(|_, (_, exp)| *exp > now);
    owners.insert(tkey, (key.clone(), now + TOKEN_TTL));
    Owner::Account(key)
}

/// Backup file names: 20261215T131415123Z.json.gz (UTC, to the millisecond), so they sort by time.
fn is_backup_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".json.gz") else { return false };
    let b = stem.as_bytes();
    b.len() == 19
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'T'
        && b[9..18].iter().all(u8::is_ascii_digit)
        && b[18] == b'Z'
}

fn backups(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(is_backup_name))
                .collect()
        })
        .unwrap_or_default();
    found.sort();
    found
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

fn stamp_now() -> String {
    let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = t.as_secs() as i64;
    let (y, m, d) = civil(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!("{y:04}{m:02}{d:02}T{:02}{:02}{:02}{:03}Z", s / 3600, s / 60 % 60, s % 60, t.subsec_millis())
}

/// ISO time of a backup, from its name.
fn saved_at(p: &Path) -> String {
    let n = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    format!("{}-{}-{}T{}:{}:{}.{}Z", &n[0..4], &n[4..6], &n[6..8], &n[9..11], &n[11..13], &n[13..15], &n[15..18])
}

/// Whether an upload is a whole backup: gzip that unpacks completely (a browser killed mid-upload
/// leaves it cut short) into a JSON object. Anything else is refused, so the newest backup kept is
/// always one that can be restored.
fn is_whole_backup(body: &[u8]) -> bool {
    let mut text = Vec::new();
    let unpacked = flate2::read::GzDecoder::new(body).take(MAX_UNPACKED + 1).read_to_end(&mut text);
    unpacked.is_ok()
        && (text.len() as u64) <= MAX_UNPACKED
        && serde_json::from_slice::<serde_json::Value>(&text).is_ok_and(|v| v.is_object())
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid header")
}

fn send(req: Request, code: u16, body: Vec<u8>, ctype: &str) {
    let res = Response::from_data(body)
        .with_status_code(code)
        .with_header(header("Content-Type", ctype))
        .with_header(header("Cache-Control", "no-store"));
    let _ = req.respond(res);
}

fn json(req: Request, code: u16, v: serde_json::Value) {
    send(req, code, v.to_string().into_bytes(), "application/json");
}

fn error(req: Request, code: u16, message: &str) {
    json(req, code, serde_json::json!({ "error": message }));
}

fn handle(st: &State, mut req: Request) {
    let path = req.url().split('?').next().unwrap_or("").to_owned();
    let method = req.method().clone();
    if !matches!((&method, path.as_str()), (Method::Get, "/api/backup" | "/api/backup/info") | (Method::Put, "/api/backup")) {
        return error(req, 404, "Not found");
    }
    let auth = req
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str().to_owned())
        .unwrap_or_default();
    let Some(token) = auth.strip_prefix("Bearer ").map(str::trim).filter(|t| !t.is_empty() && t.len() < 2048) else {
        return error(req, 401, "Spotify sign-in needed");
    };
    // For a PUT, check the size before asking Spotify anything.
    if method == Method::Put && !req.body_length().is_some_and(|n| n > 0 && n <= MAX_BYTES) {
        return error(req, 413, "Backup missing or too large");
    }
    let key = match owner_of(st, token) {
        Owner::Account(k) => k,
        Owner::Rejected => return error(req, 401, "Spotify did not accept the sign-in"),
        Owner::Unreachable => return error(req, 502, "Could not reach Spotify to check the sign-in"),
    };
    let dir = st.root.join(&key);

    if method == Method::Get {
        let found = backups(&dir);
        let Some(newest) = found.last() else { return error(req, 404, "No backup yet") };
        if path.ends_with("/info") {
            let bytes = fs::metadata(newest).map(|m| m.len()).unwrap_or(0);
            return json(req, 200, serde_json::json!({ "savedAt": saved_at(newest), "bytes": bytes }));
        }
        return match fs::read(newest) {
            Ok(data) => send(req, 200, data, "application/gzip"),
            Err(_) => error(req, 500, "Could not read the backup"),
        };
    }

    let expected = req.body_length().unwrap_or(0);
    let mut body = Vec::new();
    if req.as_reader().take(MAX_BYTES as u64 + 1).read_to_end(&mut body).is_err() || body.len() > MAX_BYTES {
        return error(req, 413, "Backup too large");
    }
    if body.len() != expected {
        return error(req, 400, "The backup arrived incomplete");
    }
    if !body.starts_with(&[0x1f, 0x8b]) {
        return error(req, 415, "Expected a gzipped backup");
    }
    if !is_whole_backup(&body) {
        return error(req, 400, "The backup is damaged or incomplete; the previous one is kept");
    }
    {
        let mut last = st.last_put.lock().unwrap();
        let now = Instant::now();
        if last.get(&key).is_some_and(|t| now.duration_since(*t) < MIN_PUT_INTERVAL) {
            return error(req, 429, "Backed up a moment ago; try again shortly");
        }
        last.insert(key.clone(), now);
    }
    let name = format!("{}.json.gz", stamp_now());
    let target = dir.join(&name);
    let tmp = dir.join(format!(".{name}.tmp"));
    let written = fs::create_dir_all(&dir).and_then(|_| fs::write(&tmp, &body)).and_then(|_| fs::rename(&tmp, &target));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
        return error(req, 500, "Could not store the backup");
    }
    let found = backups(&dir);
    for old in &found[..found.len().saturating_sub(KEEP)] {
        let _ = fs::remove_file(old);
    }
    json(req, 200, serde_json::json!({ "savedAt": saved_at(&target), "bytes": body.len() }));
}

fn main() {
    let root = env::var_os("SETLIST_BACKUP_DIR")
        .or_else(|| env::var_os("STATE_DIRECTORY"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("backups"));
    let port: u16 = env::var("SETLIST_BACKUP_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8084);
    fs::create_dir_all(&root).expect("backup directory");
    let server = Arc::new(Server::http(("127.0.0.1", port)).expect("listen"));
    let st = Arc::new(State {
        root,
        agent: ureq::AgentBuilder::new().timeout(Duration::from_secs(10)).build(),
        owners: Mutex::new(HashMap::new()),
        last_put: Mutex::new(HashMap::new()),
    });
    eprintln!("setlist-backup listening on 127.0.0.1:{port}");
    let workers: Vec<_> = (0..WORKERS)
        .map(|_| {
            let (server, st) = (Arc::clone(&server), Arc::clone(&st));
            thread::spawn(move || loop {
                match server.recv() {
                    Ok(req) => handle(&st, req),
                    Err(_) => break,
                }
            })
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
    fn dates() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(20_437), (2025, 12, 15));
        assert_eq!(civil(11_016), (2000, 2, 29));
    }

    #[test]
    fn whole_backups_only() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(br#"{"format":1,"app":"setlist","settings":{},"features":[]}"#).unwrap();
        let whole = enc.finish().unwrap();
        assert!(is_whole_backup(&whole));
        assert!(!is_whole_backup(&whole[..whole.len() - 6]), "cut short");
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(b"[1, 2").unwrap();
        assert!(!is_whole_backup(&enc.finish().unwrap()), "not JSON");
    }

    #[test]
    fn names() {
        let n = format!("{}.json.gz", stamp_now());
        assert!(is_backup_name(&n), "{n}");
        assert!(!is_backup_name(".20261215T131415123Z.json.gz.tmp"));
        assert!(!is_backup_name("20261215T131415123Z.json"));
        assert_eq!(saved_at(Path::new("x/20261215T131415123Z.json.gz")), "2026-12-15T13:14:15.123Z");
    }
}
