//! Downloaded songs as plain files on disk.
//!
//! WebKitGTK (Linux) can't play audio from `blob:` URLs or from custom URI schemes, so
//! downloads kept in IndexedDB wouldn't play there. Instead the web app PUTs each song to
//! `grom://localhost/__dl/<id>` (written to disk here) and plays it from a tiny loopback
//! HTTP server (`http://127.0.0.1:<port>/<secret>/<id>`) with byte-range support, which
//! WebKit's media stack handles like any normal stream. Only this machine can reach it, and
//! the random secret in the path keeps other local apps out.

use std::{
    borrow::Cow,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use wry::http::{
    Method, Request, Response,
    header::CONTENT_TYPE,
};

pub const PREFIX: &str = "/__dl/";
/// Largest slice returned for one open-ended range request; the player asks for more.
const MAX_SLICE: u64 = 2 * 1024 * 1024;

type Resp = Response<Cow<'static, [u8]>>;

fn reply(status: u16, body: &'static [u8]) -> Resp {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain")
        .body(Cow::Borrowed(body))
        .expect("valid response")
}

/// File name for a track id: hex, so any id is a safe file name.
fn file_for(dir: &Path, id: &str) -> PathBuf {
    let hex: String = id.bytes().map(|b| format!("{b:02x}")).collect();
    dir.join(format!("{hex}.audio"))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Ok(v) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn sniff(head: &[u8]) -> &'static str {
    if head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        "audio/webm"
    } else if head.len() >= 8 && &head[4..8] == b"ftyp" {
        "audio/mp4"
    } else if head.starts_with(b"OggS") {
        "audio/ogg"
    } else if head.starts_with(b"fLaC") {
        "audio/flac"
    } else if head.starts_with(b"ID3") || (head.len() > 1 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0) {
        "audio/mpeg"
    } else {
        "application/octet-stream"
    }
}

fn parse_range(hdr: &str, total: u64) -> Option<(u64, u64)> {
    let spec = hdr.trim().strip_prefix("bytes=")?.split(',').next()?.trim();
    let (s, e) = spec.split_once('-')?;
    if s.is_empty() {
        let n: u64 = e.parse().ok()?;
        return Some((total.saturating_sub(n), total.checked_sub(1)?));
    }
    let start: u64 = s.parse().ok()?;
    let end = if e.is_empty() {
        (start + MAX_SLICE - 1).min(total.checked_sub(1)?)
    } else {
        e.parse::<u64>().ok()?.min(total.checked_sub(1)?)
    };
    (start <= end).then_some((start, end))
}

pub fn handle(dir: &Path, req: &Request<Vec<u8>>) -> Resp {
    let id = percent_decode(req.uri().path().trim_start_matches(PREFIX));
    if id.is_empty() {
        return reply(400, b"missing id");
    }
    let path = file_for(dir, &id);

    match *req.method() {
        Method::GET | Method::HEAD => {
            // Existence/size check for the web app.
            match fs::metadata(&path) {
                Ok(m) if m.len() > 0 => Response::builder()
                    .status(200)
                    .header(CONTENT_TYPE, "text/plain")
                    .body(Cow::Owned(m.len().to_string().into_bytes()))
                    .expect("valid response"),
                _ => reply(404, b"not downloaded"),
            }
        }
        Method::PUT | Method::POST => {
            if req.body().is_empty() {
                return reply(400, b"empty body");
            }
            let tmp = path.with_extension("part");
            let ok = fs::create_dir_all(dir).is_ok()
                && fs::File::create(&tmp)
                    .and_then(|mut f| f.write_all(req.body()).and_then(|_| f.sync_all()))
                    .is_ok()
                && fs::rename(&tmp, &path).is_ok();
            if ok { reply(200, b"ok") } else { reply(500, b"write failed") }
        }
        Method::DELETE => {
            let _ = fs::remove_file(&path);
            reply(200, b"ok")
        }
        _ => reply(405, b"method not allowed"),
    }
}

/// Start the loopback server. Returns the base URL, e.g. `http://127.0.0.1:41234/<secret>/`.
pub fn start_http(dir: PathBuf) -> Option<String> {
    use std::hash::{BuildHasher, Hasher};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
    let port = listener.local_addr().ok()?.port();
    let mut secret = String::new();
    for _ in 0..2 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        );
        h.write_u32(std::process::id());
        secret.push_str(&format!("{:016x}", h.finish()));
    }
    let base = format!("http://127.0.0.1:{port}/{secret}/");
    let prefix = format!("/{secret}/");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let dir = dir.clone();
            let prefix = prefix.clone();
            std::thread::spawn(move || {
                let _ = serve_conn(stream, &dir, &prefix);
            });
        }
    });
    Some(base)
}

fn serve_conn(mut stream: std::net::TcpStream, dir: &Path, prefix: &str) -> std::io::Result<()> {
    use std::io::{BufRead, BufReader};
    stream.set_read_timeout(Some(std::time::Duration::from_secs(30)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    loop {
        // Request line + headers (keep-alive: serve several requests per connection).
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let target = parts.next().unwrap_or("").to_string();
        let mut range = None;
        let mut close = false;
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                let k = k.trim().to_ascii_lowercase();
                if k == "range" {
                    range = Some(v.trim().to_string());
                } else if k == "connection" && v.trim().eq_ignore_ascii_case("close") {
                    close = true;
                }
            }
        }

        let path = target.split('?').next().unwrap_or("");
        let file = path
            .strip_prefix(prefix)
            .filter(|id| !id.is_empty() && (method == "GET" || method == "HEAD"))
            .map(|id| file_for(dir, &percent_decode(id)));
        let (head, body) = match file {
            Some(f) => respond(&f, range.as_deref()),
            None => ("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n".to_string(), Vec::new()),
        };
        stream.write_all(head.as_bytes())?;
        stream.write_all(if close { b"Connection: close\r\n\r\n" } else { b"\r\n" })?;
        if method != "HEAD" {
            stream.write_all(&body)?;
        }
        stream.flush()?;
        if close {
            return Ok(());
        }
    }
}

/// Status line + headers (without the final blank line) and the body for one request.
fn respond(path: &Path, range: Option<&str>) -> (String, Vec<u8>) {
    let not_found = || ("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n".to_string(), Vec::new());
    let Ok(mut f) = fs::File::open(path) else { return not_found() };
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    if total == 0 {
        return not_found();
    }
    let mut magic = [0u8; 12];
    let n = f.read(&mut magic).unwrap_or(0);
    let mime = sniff(&magic[..n]);
    let (start, end, partial) = match range.map(|r| parse_range(r, total)) {
        Some(Some((s, e))) => (s, e, true),
        Some(None) => {
            return (
                format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\n"),
                Vec::new(),
            );
        }
        None => (0, total - 1, false),
    };
    let mut buf = vec![0u8; (end - start + 1) as usize];
    if f.seek(SeekFrom::Start(start)).is_err() || f.read_exact(&mut buf).is_err() {
        return not_found();
    }
    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n",
        if partial { "206 Partial Content" } else { "200 OK" },
        buf.len()
    );
    if partial {
        head.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
    }
    (head, buf)
}
