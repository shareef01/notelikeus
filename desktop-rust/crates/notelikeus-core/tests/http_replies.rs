//! Reply parsing for the Supabase transport, against the shapes the migrations return.
#![cfg(feature = "http")]

use notelikeus_core::http::{
    SupabaseTransport, classify_error, parse_apply_reply, parse_delete_reply, parse_pull_reply,
};
use notelikeus_core::model::CloudChange;
use notelikeus_core::sync::{ApplyOutcome, DeleteOutcome, TransportError};
use serde_json::json;

fn row() -> serde_json::Value {
    json!({ "type": "note", "note_id": "12", "local_id": 12, "revision": 41, "title": "T", "content": "",
            "client_timestamp": 1, "color": 0, "is_pinned": false, "is_archived": false, "is_trashed": false,
            "position": 0, "reminder_timestamp": null, "server_updated_at": 5, "labels": [], "checklist": [] })
}

#[test]
fn apply_replies() {
    assert_eq!(
        parse_apply_reply(json!({"status": "applied", "revision": 42, "server_updated_at": 9})).unwrap(),
        ApplyOutcome::Applied { revision: 42, server_updated_at: Some(9) }
    );
    assert_eq!(
        parse_apply_reply(json!({"status": "conflict", "error": "note_deleted"})).unwrap(),
        ApplyOutcome::Deleted
    );
    assert_eq!(
        parse_apply_reply(json!({"status": "conflict", "error": "note_not_found"})).unwrap(),
        ApplyOutcome::NotFound
    );
    assert!(matches!(
        parse_apply_reply(json!({"status": "conflict", "current": row()})).unwrap(),
        ApplyOutcome::Conflict { current } if current.revision == Some(41)
    ));
    assert!(parse_apply_reply(json!({"status": "applied"})).is_err(), "applied without a revision");
    assert!(parse_apply_reply(json!([])).is_err(), "an empty array is not a reply");
}

#[test]
fn delete_replies() {
    assert_eq!(
        parse_delete_reply(json!({"status": "applied", "revision": 3, "deleted_at": 1})).unwrap(),
        DeleteOutcome::Deleted
    );
    assert_eq!(
        parse_delete_reply(json!({"status": "applied", "idempotent": true})).unwrap(),
        DeleteOutcome::AlreadyGone
    );
    assert_eq!(
        parse_delete_reply(json!({"status": "conflict", "error": "note_not_found"})).unwrap(),
        DeleteOutcome::AlreadyGone
    );
    assert!(matches!(
        parse_delete_reply(json!({"status": "conflict", "current": row()})).unwrap(),
        DeleteOutcome::Conflict { .. }
    ));
}

#[test]
fn pull_replies() {
    let page = parse_pull_reply(json!({
        "changes": [row(), {"type": "tombstone", "note_id": "13", "revision": 43, "deleted_at": 7}],
        "has_more": true, "wipe_generation": 2
    }))
    .unwrap();
    assert!(page.has_more);
    assert_eq!(page.wipe_generation, 2);
    assert!(matches!(&page.changes[1], CloudChange::Tombstone(t) if t.note_id == "13"));
}

#[test]
fn errors_are_classified_by_code_never_by_message() {
    assert_eq!(classify_error(400, &json!({"code": "NL001", "message": "x"})), TransportError::WipeGenerationStale);
    assert_eq!(classify_error(400, &json!({"code": "NL002", "message": "x"})), TransportError::WipeGenerationStale);
    assert_eq!(classify_error(400, &json!({"code": "NL003"})), TransportError::AccountDeleted);
    assert_eq!(classify_error(400, &json!({"code": "NL004"})), TransportError::ReauthenticationRequired);
    assert_eq!(classify_error(400, &json!({"code": "NL005"})), TransportError::AccountNoteLimit);
    assert_eq!(classify_error(401, &json!({})), TransportError::Unauthorized);
    // A note title can say anything; it must not be read as a code.
    assert!(matches!(
        classify_error(400, &json!({"code": "22023", "message": "NL003 account_deleted"})),
        TransportError::PayloadInvalid(_)
    ));
    assert!(matches!(
        classify_error(400, &json!({"code": "23502", "message": "NL003 account_deleted"})),
        TransportError::Server(_)
    ));
}

#[test]
fn plain_http_is_refused_except_on_loopback() {
    assert!(SupabaseTransport::new("http://example.supabase.co", "k", "t").is_err());
    assert!(SupabaseTransport::new("http://127.0.0.1:54321", "k", "t").is_ok());
    assert!(SupabaseTransport::new("https://example.supabase.co", "k", "t").is_ok());
}

#[test]
fn only_https_or_this_machine_is_accepted() {
    use notelikeus_core::http::checked_base_url;
    for ok in [
        "https://abc.supabase.co",
        "https://abc.supabase.co/",
        "http://127.0.0.1:54321",
        "http://localhost:54321",
        "http://[::1]:54321",
    ] {
        assert!(checked_base_url(ok).is_ok(), "{ok}");
    }
    for bad in [
        "http://localhost.example.com",
        "http://127.0.0.1.example.com",
        "http://example.com",
        "ftp://x",
        "https://",
        "localhost:54321",
    ] {
        assert!(checked_base_url(bad).is_err(), "{bad}");
    }
    assert_eq!(checked_base_url("https://abc.supabase.co/").unwrap(), "https://abc.supabase.co");
}

#[test]
fn sign_in_replies_and_errors() {
    use notelikeus_core::auth::{AuthError, classify, parse_session};
    let session = parse_session(
        &json!({ "access_token": "a", "refresh_token": "r", "expires_in": 3600, "user": { "id": "u-1", "email": "e@x.test" } }),
        1_000,
    )
    .unwrap();
    assert_eq!((session.user_id.as_str(), session.expires_at_ms), ("u-1", 3_601_000));
    assert!(session.needs_refresh(3_541_000) && !session.needs_refresh(3_540_999));
    assert!(parse_session(&json!({ "user": { "id": "u" } }), 0).is_err(), "no token is not a session");
    assert_eq!(classify(429, &json!({})), AuthError::RateLimited);
    assert_eq!(classify(400, &json!({ "error_code": "over_email_send_rate_limit" })), AuthError::RateLimited);
    assert_eq!(classify(403, &json!({ "error_code": "otp_expired" })), AuthError::InvalidCode);
    assert_eq!(classify(400, &json!({ "error_code": "captcha_failed" })), AuthError::CaptchaRequired);
    assert_eq!(classify(400, &json!({ "error_code": "refresh_token_not_found" })), AuthError::SessionExpired);
    // A message mentioning a code is not a code.
    assert!(matches!(classify(400, &json!({ "msg": "otp_expired" })), AuthError::Refused { .. }));
}

#[test]
fn captcha_state_and_challenge_url() {
    use notelikeus_core::captcha::{challenge_url, checked_page_url, new_state};
    let (a, b) = (new_state().unwrap(), new_state().unwrap());
    assert_ne!(a, b);
    assert_eq!(a.len(), 32);
    assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'), "{a}");
    assert_eq!(challenge_url("https://x.test/captcha", "s"), "https://x.test/captcha?return=app&state=s");
    assert_eq!(challenge_url("https://x.test/captcha?v=1", "s"), "https://x.test/captcha?v=1&return=app&state=s");
    assert!(checked_page_url("https://notelikeus.pages.dev/captcha").is_ok());
    assert!(checked_page_url("http://127.0.0.1:4174/captcha.html").is_ok());
    assert!(checked_page_url("http://notelikeus.pages.dev/captcha").is_err());
}

#[test]
fn only_the_page_this_app_opened_can_hand_back_a_token() {
    use notelikeus_core::captcha::{is_return_url, token_from_return_url};
    let state = "abcdefghijklmnop1234";
    let ok = format!("notelikeus-captcha://token?state={state}&token=0.ABC_def-123%2Bx");
    assert_eq!(token_from_return_url(&ok, state).as_deref(), Some("0.ABC_def-123+x"));
    assert!(is_return_url(&ok) && is_return_url("NOTELIKEUS-CAPTCHA://token?x"));
    for bad in [
        "notelikeus-captcha://token?state=wrong-state-0000000&token=t".to_string(),
        format!("notelikeus-captcha://token?state={state}"),
        format!("notelikeus-captcha://token?state={state}&token="),
        format!("notelikeus-captcha://other?state={state}&token=t"),
        format!("https://evil.test/?state={state}&token=t"),
        format!("notelikeus-captcha://token?state={state}&token=a&token=b"),
        format!("notelikeus-captcha://token?state={state}&token=has%20space"),
        format!("notelikeus-captcha://token?state={state}&token={}", "x".repeat(5000)),
    ] {
        assert_eq!(token_from_return_url(&bad, state), None, "{bad}");
    }
    assert_eq!(token_from_return_url(&ok, ""), None, "an empty expected state accepts nothing");
}

#[test]
fn publishable_key_rejects_secret_and_service_role_keys() {
    use notelikeus_core::http::checked_publishable_key;
    assert!(checked_publishable_key("sb_publishable_demo_123").is_ok());
    assert!(checked_publishable_key("sb_secret_nope").is_err());
    assert!(checked_publishable_key("").is_err());

    // eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig
    assert!(checked_publishable_key("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig").is_err());
    // eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig
    assert!(checked_publishable_key("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig").is_ok());
}

#[test]
fn checked_base_url_refuses_userinfo_and_bad_ports() {
    use notelikeus_core::http::checked_base_url;
    for bad in [
        "https://user@example.supabase.co",
        "http://127.0.0.1@evil.com:54321",
        "https://127.0.0.1:0",
        "https://[::1:54321",
    ] {
        assert!(checked_base_url(bad).is_err(), "{bad}");
    }
}

#[test]
fn apply_note_change_with_placements_falls_back_on_pgrst202() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    use notelikeus_core::model::{ApplyNoteChangeArgs, AttachmentPlacementArg, Note};
    use notelikeus_core::sync::Transport;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen_server = Arc::clone(&seen);
    let server = std::thread::spawn(move || {
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut req_bytes = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut buf).unwrap();
                assert!(n > 0, "unexpected EOF reading request headers");
                req_bytes.extend_from_slice(&buf[..n]);
                if let Some(pos) = req_bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let header_str = String::from_utf8_lossy(&req_bytes[..header_end]).to_string();
            let content_len: usize = header_str
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse().ok()).flatten()
                })
                .unwrap_or(0);
            while req_bytes.len() < header_end + content_len {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                req_bytes.extend_from_slice(&buf[..n]);
            }
            let path = header_str.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("").to_string();
            seen_server.lock().unwrap().push(path.clone());
            let response = if path.ends_with("/apply_note_change_with_placements") {
                let body = r#"{"code":"PGRST202","message":"Could not find the function"}"#;
                format!(
                    "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
            } else {
                let body = r#"{"status":"applied","revision":9,"server_updated_at":1234}"#;
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
            };
            stream.write_all(response.as_bytes()).unwrap();
            stream.flush().unwrap();
            let _ = stream.shutdown(std::net::Shutdown::Write);
        }
    });

    let mut transport = SupabaseTransport::new(&format!("http://{addr}"), "sb_publishable_demo", "tok").unwrap();
    let mut note = Note::new(42, 1_000);
    note.content = "Before\nAfter".into();
    let args = ApplyNoteChangeArgs::new(&note, Some(1), vec!["att-1".into()], 0).with_placements(vec![
        AttachmentPlacementArg { attachment_id: "att-1".into(), body_sha256: "a".repeat(64), offset: 7, ordinal: 0 },
    ]);
    let outcome = transport.apply_note_change(&args).unwrap();
    server.join().unwrap();

    assert_eq!(outcome, ApplyOutcome::Applied { revision: 9, server_updated_at: Some(1234) });
    assert_eq!(
        *seen.lock().unwrap(),
        vec!["/rest/v1/rpc/apply_note_change_with_placements", "/rest/v1/rpc/apply_note_change"]
    );
}

#[test]
fn a_snapshot_that_keeps_changing_is_read_again_after_a_pause_and_then_refused() {
    use std::io::{BufRead, BufReader, Read, Write};

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    // Three reads of two pages each: the second page always reports a newer revision.
    let server = std::thread::spawn(move || {
        for request in 1..=6 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if let Some((name, value)) = line.split_once(':')
                    && name.eq_ignore_ascii_case("content-length")
                {
                    length = value.trim().parse().unwrap();
                }
                if line == "\r\n" {
                    break;
                }
            }
            reader.read_exact(&mut vec![0; length]).unwrap();
            let next = if request % 2 == 1 { "\"1\"" } else { "null" };
            let body = format!(
                r#"{{"items":[],"next_after":{next},"state":{{"head_revision":{request},"wipe_generation":0,"note_count":0,"tombstone_count":0}}}}"#
            );
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let transport = SupabaseTransport::new(&format!("http://{addr}"), "sb_publishable_demo", "tok").unwrap();

    let started = std::time::Instant::now();
    let result = transport.fetch_full_snapshot_rows();

    assert!(result.is_err_and(|error| format!("{error:?}").contains("kept changing")));
    assert!(started.elapsed() >= std::time::Duration::from_millis(2_500));
    server.join().unwrap();
}

/// Serves one HTTP response to one connection on a loopback port, then stops.
fn serve_once(response: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = stream.read(&mut buf);
        stream.write_all(&response).unwrap();
        let _ = stream.flush();
        let _ = stream.shutdown(std::net::Shutdown::Write);
    });
    (format!("http://{addr}"), handle)
}

fn image_response(body: &[u8], hash_header: Option<&str>) -> Vec<u8> {
    let mut head = format!("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\n", body.len());
    if let Some(hash) = hash_header {
        head.push_str(&format!("X-Content-SHA256: {hash}\r\n"));
    }
    head.push_str("Connection: close\r\n\r\n");
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(body);
    bytes
}

#[test]
fn downloads_are_checked_against_the_workers_content_hash() {
    use notelikeus_core::http::{AttachmentError, AttachmentsClient};
    use sha2::{Digest, Sha256};
    let body = b"\x89PNG\r\n\x1a\nnot really a png";
    let good: String = Sha256::digest(body).iter().map(|b| format!("{b:02x}")).collect();

    let (url, server) = serve_once(image_response(body, Some(&good.to_uppercase())));
    let bytes = AttachmentsClient::new(&url, "tok").unwrap().download("1", "att").unwrap();
    server.join().unwrap();
    assert_eq!(bytes, body, "a matching hash (any case) passes");

    let (url, server) = serve_once(image_response(body, Some(&"0".repeat(64))));
    let result = AttachmentsClient::new(&url, "tok").unwrap().download("1", "att");
    server.join().unwrap();
    assert!(matches!(result, Err(AttachmentError::Network(ref m)) if m.contains("integrity")), "{result:?}");

    let (url, server) = serve_once(image_response(body, None));
    let bytes = AttachmentsClient::new(&url, "tok").unwrap().download("1", "att").unwrap();
    server.join().unwrap();
    assert_eq!(bytes, body, "an older Worker without the header is still accepted");
}
