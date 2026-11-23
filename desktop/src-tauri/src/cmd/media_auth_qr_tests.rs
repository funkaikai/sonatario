use super::*;
use serde_json::json;

struct MockTransport {
    replies: Mutex<VecDeque<(String, Reply)>>,
    requests: std::sync::Arc<Mutex<Vec<(String, String)>>>,
}

impl Transport for MockTransport {
    fn request<'a>(&'a self, url: Url, cookies: &'a LoginCookies) -> FetchFuture<'a> {
        Box::pin(async move {
            self.requests.lock().unwrap().push((url.path().into(), cookies.header()));
            let (expected_path, response) = self.replies.lock().unwrap().pop_front().expect("unexpected request");
            assert_eq!(url.path(), expected_path);
            Ok(response)
        })
    }
}

fn reply(value: serde_json::Value, cookies: &[&str]) -> Reply {
    let mut headers = header::HeaderMap::new();
    for cookie in cookies {
        headers.append(header::SET_COOKIE, cookie.parse().unwrap());
    }
    Reply {
        status: 200,
        headers,
        body: serde_json::to_vec(&value).unwrap(),
    }
}

fn generated() -> Reply {
    reply(
        json!({"code":0,"data":{"url":"https://passport.bilibili.com/h5-app/passport/login/scan?key=synthetic",
        "qrcode_key":"synthetic-key"}}),
        &["buvid3=synthetic-device; Domain=.bilibili.com; Secure; Path=/"],
    )
}

fn polling(code: i64) -> Reply {
    reply(json!({"code":0,"data":{"code":code}}), &[])
}

fn mock(rows: Vec<(&str, Reply)>) -> (Box<dyn Transport>, std::sync::Arc<Mutex<Vec<(String, String)>>>) {
    let requests = std::sync::Arc::new(Mutex::new(Vec::new()));
    let transport = MockTransport {
        replies: Mutex::new(rows.into_iter().map(|(path, reply)| (path.into(), reply)).collect()),
        requests: requests.clone(),
    };
    (Box::new(transport), requests)
}

#[test]
fn qr_status_codes_are_explicit_and_errors_do_not_echo_responses() {
    for (code, expected) in [
        (86101, PollState::Waiting),
        (86090, PollState::Confirming),
        (86038, PollState::Expired),
        (0, PollState::Authenticated),
    ] {
        assert!(poll_state(code).unwrap() == expected);
    }
    assert_eq!(poll_state(-1).err().unwrap().code, "qr_protocol");
    let error = data::<PollData>(&reply(json!({"code":-400,"message":"SESSDATA=secret","data":{}}), &[]))
        .err()
        .unwrap();
    assert!(!error.message.contains("secret"));
    assert!(data::<Generated>(&reply(json!({"code":0,"data":null}), &[])).is_err());
    assert!(data::<PollData>(&Reply {
        status: 302,
        headers: header::HeaderMap::new(),
        body: vec![]
    })
    .is_err());
}

#[test]
fn callback_and_redirect_urls_are_https_bilibili_only() {
    for url in [
        "https://bilibili.com/",
        "https://passport.bilibili.com/x/passport-login/web/crossDomain?ticket=one-use",
        "https://api.bilibili.com/next",
    ] {
        assert!(trusted_url(url).is_ok());
    }
    for url in [
        "http://passport.bilibili.com/",
        "https://passport.bilibili.com:8443/",
        "https://bilibili.com.evil.test/",
        "https://evilbilibili.com/",
        "https://passport.biligame.com/",
        "https://user:password@passport.bilibili.com/",
        "https://127.0.0.1/",
        "file:///tmp/secret",
    ] {
        assert!(trusted_url(url).is_err());
    }
}

#[test]
fn cookie_collection_keeps_only_safe_expected_values_and_preserves_encoding() {
    let response = reply(
        json!({}),
        &[
            "SESSDATA=abc%2C123+encoded; Domain=.bilibili.com; Path=/; Secure; HttpOnly",
            "bili_jct=csrf; Domain=.bilibili.com; Path=/; Secure",
            "DedeUserID=123; Domain=.bilibili.com; Path=/; Secure",
            "password=never-kept; Domain=.bilibili.com; Path=/",
            "sid=wrong-domain; Domain=evil.test; Path=/",
            "buvid4=wrong-path; Domain=.bilibili.com; Path=/other",
            "b_nut=expired; Domain=.bilibili.com; Path=/; Max-Age=0",
        ],
    );
    let mut cookies = LoginCookies::default();
    cookies.read_headers(&response.headers);
    cookies.callback(&trusted_url("https://passport.bilibili.com/callback?SESSDATA=ignored&buvid3=raw%2Cvalue+plus").unwrap());
    assert!(cookies.complete());
    assert_eq!(cookies.0.len(), 4);
    assert_eq!(cookies.0["SESSDATA"].value, "abc%2C123+encoded");
    assert_eq!(cookies.0["buvid3"].value, "raw%2Cvalue+plus");
    let saved = cookies.credentials().unwrap();
    assert_eq!(saved.len(), 4);
    assert!(saved
        .iter()
        .all(|cookie| cookie.domain == "bilibili.com" && cookie.subdomains && cookie.secure && cookie.path == "/"));
    assert!(saved.iter().any(|cookie| cookie.name == "SESSDATA" && cookie.http_only));
    cookies.insert("SESSDATA", "malicious\r\nvalue", 0, false);
    assert_eq!(cookies.0["SESSDATA"].value, "abc%2C123+encoded");
    cookies.insert("SESSDATA", "", 0, false);
    assert!(!cookies.complete());
    assert!(cookies.credentials().is_err());
}

#[test]
fn cookie_expiry_and_size_are_bounded() {
    let mut cookies = LoginCookies::default();
    cookies.insert("sid", &"x".repeat(8193), 0, false);
    assert!(cookies.0.is_empty());
    cookies.insert("sid", "old", now() - 1, false);
    assert!(cookies.0.is_empty());
    cookies.read_headers(&reply(json!({}), &["sid=short-lived; Domain=.bilibili.com; Path=/; Max-Age=60"]).headers);
    assert!(cookies.0["sid"].expires > now());
    cookies.read_headers(
        &reply(
            json!({}),
            &["sid=deleted; Domain=.bilibili.com; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT"],
        )
        .headers,
    );
    assert!(cookies.0.is_empty());
}

#[tokio::test]
async fn generation_polling_confirmation_and_verified_login_use_native_cookie_state() {
    let (transport, requests) = mock(vec![
        ("/x/passport-login/web/qrcode/generate", generated()),
        ("/x/passport-login/web/qrcode/poll", polling(86101)),
        ("/x/passport-login/web/qrcode/poll", polling(86090)),
        (
            "/x/passport-login/web/qrcode/poll",
            reply(
                json!({"code":0,"data":{"code":0,
            "url":"https://passport.bilibili.com/x/passport-login/web/crossDomain?ticket=synthetic"}}),
                &[],
            ),
        ),
        (
            "/x/passport-login/web/crossDomain",
            reply(
                json!({}),
                &[
                    "SESSDATA=synthetic%2Csession; Domain=.bilibili.com; Path=/; Secure; HttpOnly",
                    "bili_jct=synthetic-csrf; Domain=.bilibili.com; Path=/; Secure",
                    "DedeUserID=123; Domain=.bilibili.com; Path=/; Secure",
                ],
            ),
        ),
        (
            "/x/web-interface/nav",
            reply(json!({"code":0,"data":{"isLogin":true,"uname":"测试用户"}}), &[]),
        ),
    ]);
    let mut session = QrSession::generate(transport).await.unwrap();
    assert!(session.modules.len() >= 21);
    assert!(session.modules.iter().all(|row| row.len() == session.modules.len()));
    assert!(session.expires_at >= now() + 175);
    assert!(session.poll().await.unwrap().0 == PollState::Waiting);
    assert!(session.poll().await.unwrap().0 == PollState::Confirming);
    let (state, name) = session.poll().await.unwrap();
    assert!(state == PollState::Authenticated);
    assert_eq!(name.as_deref(), Some("测试用户"));
    assert_eq!(session.cookies.credentials().unwrap().len(), 4);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 6);
    assert!(requests[1].1.contains("buvid3=synthetic-device"));
    assert!(requests[5].1.contains("SESSDATA=synthetic%2Csession"));
    let view = QrCodeView {
        session_id: uuid::Uuid::new_v4().to_string(),
        modules: session.modules,
        expires_at: session.expires_at,
    };
    let public = serde_json::to_string(&view).unwrap();
    assert!(!public.contains("synthetic") && !public.contains("SESSDATA") && !public.contains("ticket"));
}

#[tokio::test]
async fn generation_accepts_current_account_and_legacy_passport_qr_hosts_only() {
    for host in [
        "account.bilibili.com",
        "passport.bilibili.com",
        "api.bilibili.com",
        "account.bilibili.com.evil.test",
    ] {
        let (transport, requests) = mock(vec![(
            "/x/passport-login/web/qrcode/generate",
            reply(
                json!({"code":0,"data":{
                    "url":format!("https://{host}/h5/account-h5/auth/scan-web?key=synthetic"),
                    "qrcode_key":"synthetic-key"
                }}),
                &[],
            ),
        )]);
        let result = QrSession::generate(transport).await;
        if matches!(host, "account.bilibili.com" | "passport.bilibili.com") {
            assert!(result.is_ok());
        } else {
            assert_eq!(result.err().unwrap().code, "qr_protocol");
        }
        // QR links are encoded locally, never fetched with login credentials.
        assert_eq!(requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test]
#[ignore = "requires explicit network access and optionally a running user proxy"]
async fn live_qr_generation_and_waiting_poll() {
    let proxy = std::env::var("VIBE_BILIBILI_QR_TEST_PROXY").ok();
    let mut session = tokio::time::timeout(REQUEST_TIMEOUT, QrSession::generate(Box::new(BilibiliTransport { proxy })))
        .await
        .expect("generation timed out")
        .unwrap();
    assert!(session.modules.len() >= 21);
    let (state, account) = tokio::time::timeout(REQUEST_TIMEOUT, session.poll())
        .await
        .expect("poll timed out")
        .unwrap();
    assert!(state == PollState::Waiting);
    assert!(account.is_none());
    // No tickets, QR links or cookies are printed or persisted by this probe.
}

#[tokio::test]
async fn legacy_callback_values_are_not_decoded_or_fetched_when_complete() {
    let (transport, requests) = mock(vec![
        ("/x/passport-login/web/qrcode/generate", generated()),
        (
            "/x/passport-login/web/qrcode/poll",
            reply(
                json!({"code":0,"data":{"code":0,
            "url":"https://passport.biligame.com/callback?SESSDATA=a%2Cb+c&bili_jct=csrf&DedeUserID=123"}}),
                &[],
            ),
        ),
        (
            "/x/web-interface/nav",
            reply(json!({"code":0,"data":{"isLogin":true,"uname":"Account"}}), &[]),
        ),
    ]);
    let mut session = QrSession::generate(transport).await.unwrap();
    assert!(session.poll().await.unwrap().0 == PollState::Authenticated);
    assert_eq!(requests.lock().unwrap().len(), 3);
    assert_eq!(session.cookies.0["SESSDATA"].value, "a%2Cb+c");
}

#[tokio::test]
async fn untrusted_ticket_and_redirect_never_receive_cookies() {
    for raw in [
        "https://evil.test/callback?SESSDATA=leak",
        "http://passport.bilibili.com/callback",
    ] {
        let (transport, requests) = mock(vec![
            ("/x/passport-login/web/qrcode/generate", generated()),
            (
                "/x/passport-login/web/qrcode/poll",
                reply(json!({"code":0,"data":{"code":0,"url":raw}}), &[]),
            ),
        ]);
        let mut session = QrSession::generate(transport).await.unwrap();
        assert_eq!(session.poll().await.err().unwrap().code, "qr_protocol");
        assert_eq!(requests.lock().unwrap().len(), 2);
    }
    let mut redirect = reply(json!({}), &[]);
    redirect.status = 302;
    redirect
        .headers
        .insert(header::LOCATION, "https://evil.test/collect".parse().unwrap());
    let (transport, requests) = mock(vec![
        ("/x/passport-login/web/qrcode/generate", generated()),
        (
            "/x/passport-login/web/qrcode/poll",
            reply(
                json!({"code":0,"data":{"code":0,
            "url":"https://passport.bilibili.com/ticket"}}),
                &[],
            ),
        ),
        ("/ticket", redirect),
    ]);
    let mut session = QrSession::generate(transport).await.unwrap();
    assert!(session.poll().await.is_err());
    assert_eq!(requests.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn redirect_chain_is_bounded_and_nav_requires_explicit_confirmation() {
    let mut rows = vec![
        ("/x/passport-login/web/qrcode/generate", generated()),
        (
            "/x/passport-login/web/qrcode/poll",
            reply(
                json!({"code":0,"data":{"code":0,"url":"https://passport.bilibili.com/loop"}}),
                &[],
            ),
        ),
    ];
    for _ in 0..5 {
        let mut redirect = reply(json!({}), &[]);
        redirect.status = 302;
        redirect.headers.insert(header::LOCATION, "/loop".parse().unwrap());
        rows.push(("/loop", redirect));
    }
    let (transport, requests) = mock(rows);
    let mut session = QrSession::generate(transport).await.unwrap();
    assert!(session.poll().await.is_err());
    assert_eq!(requests.lock().unwrap().len(), 7);
    for value in [
        json!({"code":0,"data":{"isLogin":false}}),
        json!({"code":-101}),
        json!({"code":0,"data":{"uname":"Incomplete"}}),
    ] {
        let (transport, _) = mock(vec![
            ("/x/passport-login/web/qrcode/generate", generated()),
            (
                "/x/passport-login/web/qrcode/poll",
                reply(
                    json!({"code":0,"data":{"code":0,
                "url":"https://passport.bilibili.com/callback?SESSDATA=session&bili_jct=csrf&DedeUserID=123"}}),
                    &[],
                ),
            ),
            ("/x/web-interface/nav", reply(value, &[])),
        ]);
        assert!(QrSession::generate(transport).await.unwrap().poll().await.is_err());
    }
}

#[tokio::test]
async fn qr_expiry_stops_network_requests() {
    let (transport, requests) = mock(vec![("/x/passport-login/web/qrcode/generate", generated())]);
    let mut session = QrSession::generate(transport).await.unwrap();
    session.started = Instant::now() - QR_LIFETIME;
    assert!(session.poll().await.unwrap().0 == PollState::Expired);
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[test]
fn cancellation_before_generation_or_during_poll_and_replacement_reject_late_results() {
    let mut store = QrStore::default();
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    assert_eq!(store.cancel(first.clone()), None);
    assert!(store.was_cancelled(&first));
    store.active = Some(Attempt {
        id: first.clone(),
        version: 4,
        session: None,
        polling: true,
        last_poll: None,
    });
    assert_eq!(store.cancel(first.clone()), Some(4));
    assert!(store.current(&first, 4).is_err());
    store.active = Some(Attempt {
        id: second.clone(),
        version: 5,
        session: None,
        polling: false,
        last_poll: None,
    });
    assert!(store.current(&first, 4).is_err());
    assert_eq!(store.cancel(first), None);
    assert!(store.current(&second, 5).is_ok());
    assert!(store.current(&second, 4).is_err());
    for _ in 0..140 {
        store.cancel(uuid::Uuid::new_v4().to_string());
    }
    assert!(store.cancelled.len() <= 128);
}

#[test]
fn requests_require_caller_generated_random_uuids() {
    assert!(validate_id(&uuid::Uuid::new_v4().to_string()).is_ok());
    for id in ["", "arbitrary", "../../secret", "00000000-0000-0000-0000-000000000000"] {
        assert!(validate_id(id).is_err());
    }
}
