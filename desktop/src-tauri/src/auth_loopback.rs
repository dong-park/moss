use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use url::Url;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const LOOPBACK_TIMEOUT: Duration = Duration::from_secs(180);

pub fn generate_state_nonce() -> String {
    static FALLBACK_COUNTER: AtomicU64 = AtomicU64::new(1);

    let mut bytes = [0u8; 16];
    let mut filled = false;
    #[cfg(unix)]
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        if f.read_exact(&mut bytes).is_ok() {
            filled = true;
        }
    }
    if !filled {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let ctr = FALLBACK_COUNTER.fetch_add(1, Ordering::Relaxed) as u128;
        let mixed = nanos ^ (ctr << 64) ^ 0x9e37_79b9_7f4a_7c15_u128;
        bytes = mixed.to_be_bytes();
    }

    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn parse_callback_form(body: &str) -> (Option<String>, Option<String>) {
    let mut state = None;
    let mut id_token = None;
    for (k, v) in url::form_urlencoded::parse(body.as_bytes()) {
        if k == "state" && !v.is_empty() {
            state = Some(v.into_owned());
        } else if k == "idToken" && !v.is_empty() {
            id_token = Some(v.into_owned());
        }
    }
    (state, id_token)
}

pub fn render_callback_html(title: &str, message: &str, auto_close: bool) -> String {
    let close_script = if auto_close {
        "<script>setTimeout(function(){window.close();},300);</script>"
    } else {
        ""
    };
    format!(
        r#"<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{title}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #ebecee; color: #1d1d1f; margin: 0; min-height: 100vh; display: grid; place-items: center; }}
  .card {{ background: rgba(255,255,255,0.92); border-radius: 18px; padding: 28px 32px; max-width: 380px; text-align: center; box-shadow: 0 12px 40px rgba(0,0,0,0.08); }}
  h1 {{ font-size: 18px; margin: 0 0 8px; }}
  p {{ font-size: 13px; color: #636366; margin: 0; line-height: 1.5; }}
</style>
</head>
<body>
  <div class="card">
    <h1>{title}</h1>
    <p>{message}</p>
  </div>
  {close_script}
</body>
</html>
"#
    )
}

pub fn build_desktop_auth_url(origin: &Url, port: u16, state: &str) -> Result<Url, String> {
    if !matches!(origin.scheme(), "http" | "https") || origin.host_str().is_none() {
        return Err("invalid origin URL".to_string());
    }
    let mut target = origin.clone();
    target.set_fragment(None);
    target.set_path("/desktop-auth");
    target.set_query(None);
    target
        .query_pairs_mut()
        .append_pair("port", &port.to_string())
        .append_pair("state", state);
    Ok(target)
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn read_http_request(stream: &mut TcpStream) -> Result<(String, String, String), String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        if let Some(end) = find_header_end(&buf) {
            break end;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err("request header too large".to_string());
        }
        let n = stream
            .read(&mut chunk)
            .map_err(|e| format!("read header failed: {e}"))?;
        if n == 0 {
            return Err("connection closed before headers".to_string());
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let header_str = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| "non-utf8 request headers".to_string())?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_ascii_uppercase();
    let path = parts.next().unwrap_or_default().to_string();

    let mut content_length = 0usize;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }
    if content_length > MAX_BODY_BYTES {
        return Err("request body too large".to_string());
    }

    let mut body_bytes = buf[header_end..].to_vec();
    while body_bytes.len() < content_length {
        let remaining = content_length - body_bytes.len();
        let read_len = remaining.min(chunk.len());
        let n = stream
            .read(&mut chunk[..read_len])
            .map_err(|e| format!("read body failed: {e}"))?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&chunk[..n]);
    }
    body_bytes.truncate(content_length);

    let body = String::from_utf8_lossy(&body_bytes).into_owned();
    Ok((method, path, body))
}

fn write_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

pub fn wait_for_loopback_token(
    listener: TcpListener,
    expected_state: &str,
    cancel_gen: &AtomicU64,
    my_gen: u64,
    timeout: Duration,
) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("failed to set loopback listener nonblocking: {e}"))?;

    let deadline = Instant::now() + timeout;
    loop {
        if cancel_gen.load(Ordering::SeqCst) != my_gen {
            return Err("cancelled".to_string());
        }
        if Instant::now() >= deadline {
            return Err("timeout".to_string());
        }

        match listener.accept() {
            Ok((mut stream, _addr)) => {
                let _ = stream.set_nonblocking(false);
                let Ok((method, path, body)) = read_http_request(&mut stream) else {
                    write_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "text/plain; charset=utf-8",
                        "Bad Request",
                    );
                    continue;
                };

                if method == "GET" || path == "/favicon.ico" {
                    write_http_response(
                        &mut stream,
                        "404 Not Found",
                        "text/plain; charset=utf-8",
                        "Not Found",
                    );
                    continue;
                }

                if method == "POST" && path.starts_with("/callback") {
                    let (state, id_token) = parse_callback_form(&body);
                    if state.as_deref() == Some(expected_state) {
                        if let Some(token) = id_token {
                            let html = render_callback_html(
                                "Moss 로그인 완료",
                                "로그인이 완료되었어요. 이 탭을 닫고 Moss 앱으로 돌아가세요.",
                                true,
                            );
                            write_http_response(
                                &mut stream,
                                "200 OK",
                                "text/html; charset=utf-8",
                                &html,
                            );
                            return Ok(token);
                        }
                    }

                    let html = render_callback_html(
                        "로그인 확인 실패",
                        "요청이 만료되었거나 올바르지 않아요. Moss 앱에서 다시 시도해 주세요.",
                        false,
                    );
                    write_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "text/html; charset=utf-8",
                        &html,
                    );
                } else {
                    write_http_response(
                        &mut stream,
                        "405 Method Not Allowed",
                        "text/plain; charset=utf-8",
                        "Method Not Allowed",
                    );
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => {
                return Err(format!("loopback accept error: {e}"));
            }
        }
    }
}

pub fn start_browser_google_auth_blocking(
    app: AppHandle,
    origin: Url,
    cancel_gen: Arc<AtomicU64>,
) -> Result<String, String> {
    let my_gen = cancel_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to bind loopback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to read loopback port: {e}"))?
        .port();

    let state = generate_state_nonce();
    let auth_url = build_desktop_auth_url(&origin, port, &state)?;

    app.opener()
        .open_url(auth_url.as_str(), None::<&str>)
        .map_err(|e| format!("failed to open system browser: {e}"))?;

    wait_for_loopback_token(listener, &state, &cancel_gen, my_gen, LOOPBACK_TIMEOUT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_state_nonce_is_32_hex_and_unique() {
        let a = generate_state_nonce();
        let b = generate_state_nonce();
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn parse_callback_form_extracts_state_and_token() {
        let (state, token) = parse_callback_form("state=abc123&idToken=header.payload.sig");
        assert_eq!(state.as_deref(), Some("abc123"));
        assert_eq!(token.as_deref(), Some("header.payload.sig"));

        let (empty_state, empty_token) = parse_callback_form("state=&foo=bar");
        assert_eq!(empty_state, None);
        assert_eq!(empty_token, None);
    }

    #[test]
    fn build_desktop_auth_url_normalizes_origin_path() {
        let origin = Url::parse("http://localhost:3000/b/some-board?foo=bar").unwrap();
        let built = build_desktop_auth_url(&origin, 54321, "deadbeef").unwrap();
        assert_eq!(
            built.as_str(),
            "http://localhost:3000/desktop-auth?port=54321&state=deadbeef"
        );
    }

    #[test]
    fn wait_for_loopback_token_accepts_valid_post_and_ignores_bad_state() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let cancel_gen = Arc::new(AtomicU64::new(1));
        let cancel_clone = Arc::clone(&cancel_gen);

        let handle = std::thread::spawn(move || {
            wait_for_loopback_token(
                listener,
                "expected-nonce",
                &cancel_clone,
                1,
                Duration::from_secs(5),
            )
        });

        // 1. Send wrong state -> expect HTTP 400
        let bad_body = "state=wrong-nonce&idToken=bad-token";
        let mut s1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let req1 = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{bad_body}",
            bad_body.len()
        );
        s1.write_all(req1.as_bytes()).unwrap();
        let mut resp1 = String::new();
        s1.read_to_string(&mut resp1).unwrap();
        assert!(resp1.starts_with("HTTP/1.1 400 Bad Request"));

        // 2. Send valid state -> expect HTTP 200 and token resolved
        let good_body = "state=expected-nonce&idToken=valid.jwt.token";
        let mut s2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let req2 = format!(
            "POST /callback HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{good_body}",
            good_body.len()
        );
        s2.write_all(req2.as_bytes()).unwrap();
        let mut resp2 = String::new();
        s2.read_to_string(&mut resp2).unwrap();
        assert!(resp2.starts_with("HTTP/1.1 200 OK"));

        let resolved = handle.join().unwrap().unwrap();
        assert_eq!(resolved, "valid.jwt.token");
    }
}
