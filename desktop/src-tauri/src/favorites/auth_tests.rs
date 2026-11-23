use super::*;

fn row(domain: &str, name: &str, value: &str) -> String {
    format!("{domain}\tTRUE\t/\tTRUE\t0\t{name}\t{value}\n")
}
fn jar(rows: &str) -> Vec<u8> {
    format!("# Netscape HTTP Cookie File\n{rows}").into_bytes()
}
fn youtube(rows: &str) -> Vec<Cookie> {
    parse_jar(Platform::Youtube, &jar(rows), 100).unwrap()
}

#[test]
fn imports_only_platform_cookies_preserving_httponly_and_scopes() {
    let rows = format!(
        "{}{}{}",
        row("#HttpOnly_.youtube.com", "SID", "synthetic-session"),
        row(".youtube.com", "SAPISID", "synthetic-principal"),
        row(".google.com", "SID", "do-not-keep")
    );
    let cookies = youtube(&rows);
    assert_eq!(cookies.len(), 2);
    assert!(cookies[0].http_only);
    let session = make_session(Platform::Youtube, &cookies).unwrap();
    assert_eq!(session.account_key.len(), 32);
    assert!(session.account_key.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert!(session.jar.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID"));
    assert!(!session.jar.contains("google.com"));
    assert!(!session.account_key.contains("synthetic"));
}

#[test]
fn refuses_logged_out_expired_wrong_scope_and_injected_cookies() {
    let visitor = youtube(&row(".youtube.com", "VISITOR_INFO1_LIVE", "visitor"));
    assert!(make_session(Platform::Youtube, &visitor).is_err());
    let expired = b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t99\tSID\tsecret\n";
    assert!(parse_jar(Platform::Youtube, expired, 100).is_err());
    let wrong_scope = youtube(&(row(".evil.youtube.com", "SID", "fake") + &row(".evil.youtube.com", "SAPISID", "fake")));
    assert!(make_session(Platform::Youtube, &wrong_scope).is_err());
    for bad in [
        row(".youtube.com", "SID", "bad\rvalue"),
        row(".youtube.com", "bad;name", "value"),
        row("youtube.com.evil.test", "SID", "fake"),
        row(".youtube.com", "SID", "bad\tvalue"),
    ] {
        let result = parse_jar(Platform::Youtube, &jar(&bad), 100);
        assert!(result.is_err());
        assert!(!result.err().unwrap().to_string().contains("bad"));
    }
    assert!(parse_jar(Platform::Youtube, &vec![0; LIMIT + 1], 100).is_err());
}

#[test]
fn stable_uids_namespace_accounts_without_exposing_them() {
    let bili = |uid: &str, token: &str| {
        let cookies = parse_jar(
            Platform::Bilibili,
            &jar(&(row(".bilibili.com", "SESSDATA", token) + &row(".bilibili.com", "DedeUserID", uid))),
            100,
        )
        .unwrap();
        make_session(Platform::Bilibili, &cookies).unwrap().account_key
    };
    assert_eq!(bili("user-one", "session-one"), bili("user-one", "session-two"));
    assert_ne!(bili("user-one", "session-one"), bili("user-two", "session-one"));
    let douyin = |uid: &str, token: &str| {
        let cookies = parse_jar(
            Platform::Douyin,
            &jar(&(row(".douyin.com", "sessionid", token) + &row(".douyin.com", "uid_tt", uid))),
            100,
        )
        .unwrap();
        make_session(Platform::Douyin, &cookies).unwrap().account_key
    };
    assert_eq!(douyin("user-one", "session-one"), douyin("user-one", "session-two"));
    assert_ne!(bili("user-one", "session-one"), douyin("user-one", "session-one"));
}

#[test]
fn navigation_allows_only_platform_or_required_auth_hosts() {
    for address in ["https://www.youtube.com/", "https://accounts.google.com/ServiceLogin"] {
        assert!(allowed_navigation(Platform::Youtube, &Url::parse(address).unwrap()));
    }
    for address in [
        "http://www.youtube.com/",
        "https://youtube.com.evil.test/",
        "https://www.youtube.com:8443/",
        "https://user@www.youtube.com/",
        "https://evil.test/",
        "https://www.google.com/",
    ] {
        assert!(!allowed_navigation(Platform::Youtube, &Url::parse(address).unwrap()));
    }
    assert!(!allowed_navigation(
        Platform::Douyin,
        &Url::parse("https://accounts.google.com/").unwrap()
    ));
    assert!(allowed_navigation(
        Platform::Douyin,
        &Url::parse("https://sso.douyin.com/").unwrap()
    ));
}

#[test]
fn browser_normalized_root_cookies_retain_platform_subdomain_use() {
    // Cookie::domain removes the leading native dot before Tauri returns it.
    let native = tauri::webview::Cookie::build(("SID", "synthetic"))
        .domain(".youtube.com")
        .build();
    assert_eq!(native.domain(), Some("youtube.com"));
    assert!(normalized_browser_domain(Platform::Youtube, native.domain().unwrap()));
    assert!(!normalized_browser_domain(Platform::Youtube, "www.youtube.com"));
    assert!(!normalized_browser_domain(Platform::Douyin, "sso.douyin.com"));
}
