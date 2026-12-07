//! Fixed, non-sensitive download errors and a bounded retry policy.
use std::time::Duration;

#[derive(Debug)]
pub(crate) struct DownloadFailure {
    pub code: &'static str,
    pub message: &'static str,
    pub http_status: Option<u16>,
    pub api_code: Option<i32>,
    pub auth_expired: bool,
    retry: Retry,
}

#[derive(Debug)]
enum Retry {
    Never,
    Transient,
    After(Duration),
}

impl DownloadFailure {
    pub fn classify(output: &str) -> Self {
        let lower = output.to_ascii_lowercase();
        // A failed CONNECT handshake has not reached the media site's HTTPS endpoint.
        // Its 429/407 must not be reported as a platform denial or an expired login.
        if contains_any(
            &lower,
            &[
                "proxyerror",
                "proxy error",
                "tunnel connection failed:",
                "connect tunnel failed",
            ],
        ) {
            let http_status = http_statuses(&lower).first().copied();
            let (code, message) = match http_status {
                Some(429) => (
                    "proxy_rate_limited",
                    "代理连接受到限流（HTTP 429），请检查本机代理状态并稍后重试",
                ),
                Some(407) => (
                    "proxy_auth_required",
                    "代理要求认证（HTTP 407），请检查代理配置；不是 B 站登录失效",
                ),
                Some(403) => ("proxy_access_denied", "代理拒绝建立连接（HTTP 403），请检查代理配置"),
                _ => ("proxy_connection", "无法建立代理连接，请检查代理地址、端口和运行状态"),
            };
            return Self {
                code,
                message,
                http_status,
                api_code: None,
                auth_expired: false,
                retry: Retry::Never,
            };
        }
        let expired = contains_any(
            &lower,
            &[
                "cookies have expired",
                "cookie has expired",
                "cookies expired",
                "cookie expired",
                "expired cookies",
                "expired cookie",
                "invalid cookies",
                "invalid cookie",
                "cookies are no longer valid",
                "session has expired",
                "session expired",
                "session is expired",
                "invalid session",
                "session is invalid",
            ],
        );
        let login_required = contains_any(
            &lower,
            &[
                "login required",
                "login is required",
                "please login",
                "please log in",
                "must log in",
                "need to log in",
                "log in to",
                "sign in to",
                "please sign in",
                "authentication required",
                "authentication is required",
                "not logged in",
            ],
        );
        let auth_expired = expired || login_required;
        let statuses = http_statuses(&lower);
        // Denials take precedence over retryable errors and generic wrappers such as
        // "Unable to download webpage". Never keep retrying a blocked request.
        let http_status = [412, 403, 429, 404, 410, 401, 567]
            .into_iter()
            .find(|status| statuses.contains(status))
            .or_else(|| statuses.iter().copied().find(|status| (400..500).contains(status)))
            .or_else(|| statuses.first().copied());
        // Bilibili may reject playback in an HTTP 200 JSON response. Its API's
        // -401 is a business rejection, not HTTP 401 or proof of an expired login.
        let api_code = if http_status.is_none() && !auth_expired {
            bilibili_api_code(&lower)
        } else {
            None
        };

        let (code, message, retry) = match http_status {
            Some(567) => (
                "cdn_access_denied",
                "视频服务拒绝访问（HTTP 567），请稍后手动重试，或使用本地视频生成图文笔记",
                Retry::Never,
            ),
            Some(412) => (
                "platform_blocked",
                "平台拒绝访问（HTTP 412），请稍后手动重试；可在浏览器确认能否播放，或更新已授权的登录态",
                Retry::Never,
            ),
            Some(403) => (
                "access_denied",
                "平台拒绝访问（HTTP 403），请在浏览器确认播放权限；可更新已授权的登录态后手动重试",
                Retry::Never,
            ),
            Some(429) => (
                "rate_limited",
                "平台限制了请求频率（HTTP 429），请稍后重试",
                retry_after(&lower).map_or(Retry::Never, Retry::After),
            ),
            Some(404 | 410) => ("media_unavailable", "视频不可用、已删除或链接已失效", Retry::Never),
            Some(401) => (
                "auth_required",
                "平台要求登录，请确认访问权限并更新登录态后重试",
                Retry::Never,
            ),
            Some(500..=599) => ("server_error", "媒体平台服务暂时异常，请稍后重试", Retry::Transient),
            Some(_) => (
                "http_error",
                "媒体平台返回请求错误，请检查链接或在浏览器确认能否正常播放",
                Retry::Never,
            ),
            None if expired => ("auth_expired", "登录态已失效，请重新扫码登录或导入后重试", Retry::Never),
            None if login_required => (
                "auth_required",
                "平台要求登录，请确认访问权限并更新登录态后重试",
                Retry::Never,
            ),
            None if api_code.is_some() => (
                "bilibili_api_rejected",
                "B 站拒绝了播放信息请求（业务校验失败），请在浏览器确认能否播放后手动重试",
                Retry::Never,
            ),
            None if bilibili_signal(&lower, "you have exceeded the rate limit. try again later") => (
                "platform_rate_limited",
                "B 站页面提示请求过于频繁，请稍后手动重试",
                Retry::Never,
            ),
            None if bilibili_signal(&lower, "unable to extract initial state") => (
                "extractor_changed",
                "下载器无法解析 B 站页面，请检查下载器更新或选择本地文件",
                Retry::Never,
            ),
            None if contains_any(
                &lower,
                &[
                    "fresh cookies",
                    "cookies are needed",
                    "cookies-needed",
                    "cookies are required",
                    "cookie required",
                ],
            ) =>
            {
                (
                    "cookies_required",
                    "平台要求有效 Cookie；请更新该平台的登录态后手动重试",
                    Retry::Never,
                )
            }
            None if contains_any(&lower, &["unsupported url", "no suitable extractor"]) => (
                "unsupported_url",
                "该链接暂不受下载器支持，请选择本地音视频文件",
                Retry::Never,
            ),
            None if contains_any(
                &lower,
                &[
                    "private video",
                    "video is private",
                    "video unavailable",
                    "video is unavailable",
                    "video has been removed",
                    "video has been deleted",
                    "video does not exist",
                    "this video is not available",
                ],
            ) =>
            {
                ("media_unavailable", "视频不可用、已删除或链接已失效", Retry::Never)
            }
            None if contains_any(&lower, &["no video formats found", "requested format is not available"]) => (
                "no_media_formats",
                "下载器未找到可用的音视频格式，平台可能暂不兼容；可以选择本地文件",
                Retry::Never,
            ),
            None if contains_any(&lower, &["timed out", "timeouterror", "timeout error"]) => {
                ("network_timeout", "连接媒体平台超时，请检查网络或稍后重试", Retry::Transient)
            }
            None if contains_any(
                &lower,
                &["unexpected_eof_while_reading", "eof occurred in violation of protocol"],
            ) =>
            {
                (
                    "network_tls_eof",
                    "连接视频来源时 TLS 连接被提前关闭，请检查网络代理设置后重试",
                    Retry::Never,
                )
            }
            None if contains_any(
                &lower,
                &[
                    "connection reset",
                    "connectionreseterror",
                    "connection aborted",
                    "connection refused",
                    "connectionrefusederror",
                    "connection broken",
                    "connectionerror",
                    "remote end closed connection",
                    "remotedisconnected",
                    "network is unreachable",
                    "network unreachable",
                    "temporary failure in name resolution",
                    "getaddrinfo failed",
                ],
            ) =>
            {
                (
                    "network_connection",
                    "与媒体平台的连接中断，请检查网络或稍后重试",
                    Retry::Transient,
                )
            }
            None => (
                "download_failed",
                "媒体下载失败，尚未确定具体原因；可以查看诊断日志或选择本地文件",
                Retry::Never,
            ),
        };
        Self {
            code,
            message,
            http_status,
            api_code,
            auth_expired: auth_expired || http_status == Some(401),
            retry,
        }
    }

    /// Show whether this Bilibili attempt actually supplied a jar, without claiming it was accepted.
    pub fn user_message(&self, bilibili: bool, authenticated: bool) -> &'static str {
        if !bilibili {
            return self.message;
        }
        match (self.code, authenticated) {
            ("cdn_access_denied", true) => {
                "B 站视频服务器拒绝下载（HTTP 567）；本次已携带登录态。请检查网络代理设置，或选择本地视频"
            }
            ("cdn_access_denied", false) => "B 站视频服务器拒绝下载（HTTP 567）；本次未携带登录态。请在浏览器确认能否播放并检查网络代理设置，或选择本地视频",
            ("platform_blocked", true) if self.http_status == Some(412) => {
                "B 站拒绝访问（HTTP 412）；本次已携带登录态，仍未通过访问检查。请在浏览器确认该视频能否播放，或更新授权登录态后手动重试"
            }
            ("platform_blocked", false) if self.http_status == Some(412) => {
                "B 站拒绝访问（HTTP 412）；本次下载未携带登录态。可在「设置 → B 站收藏」扫码登录或导入 Cookie 文件后手动重试。登录不保证平台放行。"
            }
            ("bilibili_api_rejected", true) => {
                "B 站拒绝了播放信息请求（业务校验失败）；本次已携带登录态，仍未通过检查。请在浏览器确认能否播放后手动重试"
            }
            ("bilibili_api_rejected", false) => {
                "B 站拒绝了播放信息请求（业务校验失败）；本次未携带登录态。请在浏览器确认能否播放；登录也不保证平台放行"
            }
            ("platform_rate_limited", true) => {
                "B 站页面提示请求过于频繁；本次已携带登录态。请稍后手动重试"
            }
            ("platform_rate_limited", false) => {
                "B 站页面提示请求过于频繁；本次未携带登录态。请稍后手动重试，登录不保证解除限制"
            }
            ("extractor_changed", true) => {
                "下载器无法解析 B 站页面；本次已携带登录态。请检查下载器更新，或选择本地文件"
            }
            ("extractor_changed", false) => {
                "下载器无法解析 B 站页面；本次未携带登录态。请检查下载器更新，登录不保证解决解析问题；也可选择本地文件"
            }
            _ => self.message,
        }
    }

    /// `retries_used` excludes the initial attempt. At most two additional attempts.
    pub fn retry_delay(&self, retries_used: usize) -> Option<Duration> {
        if retries_used >= 2 {
            return None;
        }
        match self.retry {
            Retry::Never => None,
            Retry::Transient => Some(Duration::from_secs(if retries_used == 0 { 2 } else { 5 })),
            Retry::After(delay) => Some(delay),
        }
    }
}

fn contains_any(output: &str, signals: &[&str]) -> bool {
    signals.iter().any(|signal| output.contains(signal))
}

fn bilibili_signal(output: &str, signal: &str) -> bool {
    output
        .lines()
        .any(|line| line.contains("[bilibili]") && line.contains(signal))
}

fn bilibili_api_code(output: &str) -> Option<i32> {
    for line in output.lines().filter(|line| line.contains("[bilibili]")) {
        let info = line
            .split_once("unable to download video info:")
            .map(|(_, rest)| rest.trim_start());
        if info.is_some_and(|rest| rest.starts_with("352:")) || line.contains("request is rejected by server (352)") {
            return Some(-352);
        }
        if info.is_some_and(|rest| rest.starts_with("401:")) || line.contains("request is blocked by server (401)") {
            return Some(-401);
        }
    }
    None
}

fn http_statuses(output: &str) -> Vec<u16> {
    let mut statuses = Vec::new();
    for marker in [
        "http error ",
        "http error:",
        "httperror ",
        "http status ",
        "http status:",
        "http status code ",
        "status code: ",
        "http/1.1 ",
        "http/2 ",
        "http/3 ",
        "tunnel connection failed: ",
        "connect tunnel failed, response ",
    ] {
        for rest in output.split(marker).skip(1) {
            let digits: String = rest.trim_start().chars().take_while(char::is_ascii_digit).take(4).collect();
            if digits.len() == 3 {
                if let Ok(status @ 400..=599) = digits.parse::<u16>() {
                    statuses.push(status);
                }
            }
        }
    }
    statuses
}

/// yt-dlp does not always expose headers. Retry a 429 only when an explicit, bounded
/// delta-seconds value is present; do not guess or shorten a longer server delay.
fn retry_after(output: &str) -> Option<Duration> {
    let mut delay = None;
    for line in output.lines() {
        let Some((_, rest)) = line.split_once("retry-after:") else {
            continue;
        };
        let seconds = rest.split_whitespace().next()?.parse::<u64>().ok()?;
        if !(1..=60).contains(&seconds) {
            return None;
        }
        delay = Some(delay.unwrap_or(0).max(seconds));
    }
    delay.map(Duration::from_secs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_bilibili_412_is_a_denial_not_a_network_error() {
        let failure = DownloadFailure::classify(
            "ERROR: [BiliBili] 1ffso6xEyP: Unable to download webpage: HTTP Error 412: Precondition Failed \
             (caused by <HTTPError 412: Precondition Failed>)",
        );
        assert_eq!(failure.code, "platform_blocked");
        assert_eq!(failure.http_status, Some(412));
        assert!(!failure.auth_expired);
        assert!(failure.message.contains("HTTP 412"));
        assert_eq!(failure.retry_delay(0), None);
        assert_eq!(failure.retry_delay(1), None);
    }

    #[test]
    fn denial_wins_even_when_output_contains_a_transient_error() {
        let failure = DownloadFailure::classify("Connection timed out\nERROR: HTTP Error 503\nERROR: HTTP Error 403: Forbidden");
        assert_eq!(failure.code, "access_denied");
        assert_eq!(failure.http_status, Some(403));
        assert!(!failure.auth_expired);
        assert_eq!(failure.retry_delay(0), None);
    }

    #[test]
    fn a_connection_reset_has_only_two_bounded_backoffs() {
        let failure = DownloadFailure::classify(
            "Unable to download webpage: ('Connection aborted.', ConnectionResetError(54, 'Connection reset by peer'))",
        );
        assert_eq!(failure.code, "network_connection");
        assert_eq!(failure.http_status, None);
        assert_eq!(failure.retry_delay(0), Some(Duration::from_secs(2)));
        assert_eq!(failure.retry_delay(1), Some(Duration::from_secs(5)));
        assert_eq!(failure.retry_delay(2), None);
        assert_eq!(failure.retry_delay(usize::MAX), None);
    }

    #[test]
    fn timeouts_and_server_errors_are_retryable_but_other_http_errors_are_not() {
        for output in [
            "ERROR: The read operation timed out",
            "ERROR: TimeoutError()",
            "ERROR: HTTP Error 503: Service Unavailable",
        ] {
            let failure = DownloadFailure::classify(output);
            assert_eq!(failure.retry_delay(0), Some(Duration::from_secs(2)));
            assert_eq!(failure.retry_delay(1), Some(Duration::from_secs(5)));
            assert_eq!(failure.retry_delay(2), None);
        }
        let server = DownloadFailure::classify("HTTP/2 502 Bad Gateway");
        assert_eq!(server.code, "server_error");
        assert_eq!(server.http_status, Some(502));
        let after_success = DownloadFailure::classify("HTTP/2 200 OK\nERROR: HTTP Error 503: Service Unavailable");
        assert_eq!(after_success.code, "server_error");
        assert_eq!(after_success.http_status, Some(503));
        let bad_request = DownloadFailure::classify("Unable to download webpage: HTTP Error 400: Bad Request");
        assert_eq!(bad_request.code, "http_error");
        assert_eq!(bad_request.retry_delay(0), None);
    }

    #[test]
    fn rate_limits_require_an_explicit_bounded_server_delay() {
        for suffix in [
            "",
            "\nRetry-After: 0",
            "\nRetry-After: 61",
            "\nRetry-After: 120",
            "\nRetry-After: 999999999999999999999999",
            "\nRetry-After: Wed, 21 Oct 2026 07:28:00 GMT",
            "\nRetry-After: -5",
            "\nRetry-After: 2.5",
            "\nRetry-After: 5\nRetry-After: 120",
        ] {
            let failure = DownloadFailure::classify(&format!("HTTP Error 429: Too Many Requests{suffix}"));
            assert_eq!(failure.code, "rate_limited");
            assert_eq!(failure.http_status, Some(429));
            assert_eq!(failure.retry_delay(0), None, "{suffix}");
        }
        let failure = DownloadFailure::classify("HTTP Error 429\nRetry-After: 5\nRetry-After: 12");
        assert_eq!(failure.retry_delay(0), Some(Duration::from_secs(12)));
        assert_eq!(failure.retry_delay(1), Some(Duration::from_secs(12)));
        assert_eq!(failure.retry_delay(2), None);
    }

    #[test]
    fn only_an_explicit_authentication_signal_invalidates_a_session() {
        for output in [
            "ERROR: The cookies have expired",
            "ERROR: Invalid cookie",
            "ERROR: Session has expired",
            "ERROR: Login required",
            "ERROR: Sign in to confirm your age",
            "HTTP Error 401: Unauthorized",
            "HTTP Error 403: Forbidden; login required",
        ] {
            let failure = DownloadFailure::classify(output);
            assert!(failure.auth_expired, "{output}");
            assert_eq!(failure.retry_delay(0), None);
        }
        let fresh = DownloadFailure::classify("Fresh cookies (not necessarily logged in) are needed");
        assert_eq!(fresh.code, "cookies_required");
        assert!(!fresh.auth_expired);
        let denied = DownloadFailure::classify("HTTP Error 403: Forbidden");
        assert!(!denied.auth_expired);
    }

    #[test]
    fn unavailable_unsupported_and_missing_format_errors_are_distinct() {
        for output in [
            "HTTP Error 404",
            "HTTP Error 410",
            "ERROR: This video is unavailable",
            "ERROR: private video",
        ] {
            let failure = DownloadFailure::classify(output);
            assert_eq!(failure.code, "media_unavailable");
            assert_eq!(failure.retry_delay(0), None);
        }
        assert_eq!(
            DownloadFailure::classify("Unsupported URL: https://example.com").code,
            "unsupported_url"
        );
        for output in ["No video formats found!", "Requested format is not available"] {
            assert_eq!(DownloadFailure::classify(output).code, "no_media_formats");
        }
    }

    #[test]
    fn a_generic_wrapper_or_certificate_error_does_not_trigger_retries() {
        for output in [
            "Unable to download webpage",
            "ERROR: An unknown connection problem",
            "ERROR: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed",
            "ERROR: no space left on device",
            "HTTP Error 4120",
        ] {
            let failure = DownloadFailure::classify(output);
            assert_eq!(failure.code, "download_failed", "{output}");
            assert_eq!(failure.retry_delay(0), None);
        }
    }

    #[test]
    fn media_tls_eof_is_reported_without_retrying_or_expiring_cookies() {
        let failure = DownloadFailure::classify(
            "ERROR: [SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation of protocol (_ssl.c:1082)",
        );
        assert_eq!(failure.code, "network_tls_eof");
        assert_eq!(failure.http_status, None);
        assert!(!failure.auth_expired);
        assert!(failure.message.contains("TLS"));
        assert_eq!(failure.retry_delay(0), None);
    }

    #[test]
    fn output_secrets_never_enter_the_diagnostic_fields() {
        for raw in [
            "ERROR: https://example.com/private?token=secret HTTP Error 412",
            "Cookie: SESSDATA=secret; ERROR: invalid cookies",
            "ERROR: signed media URL https://example.com/secret?auth=secret connection reset",
            "ERROR: secret diagnostic failure",
        ] {
            let failure = DownloadFailure::classify(raw);
            assert!(!failure.code.contains("secret"));
            assert!(!failure.message.contains("secret"));
            assert!(!failure.message.contains("https://"));
            assert!(!failure.message.contains("SESSDATA"));
        }
    }

    #[test]
    fn proxy_failures_are_distinct_from_platform_statuses_and_login() {
        for raw in [
            "ERROR: Unable to download webpage: Tunnel connection failed: 429 Too Many Requests",
            "ERROR: ProxyError('HTTP Error 429: Too Many Requests')",
            "ERROR: curl: (56) CONNECT tunnel failed, response 429",
        ] {
            let failure = DownloadFailure::classify(raw);
            assert_eq!(failure.code, "proxy_rate_limited", "{raw}");
            assert_eq!(failure.http_status, Some(429));
            assert_eq!(failure.retry_delay(0), None);
            assert!(!failure.auth_expired);
            assert!(failure.message.contains("代理"));
        }
        let auth = DownloadFailure::classify("ProxyError: Tunnel connection failed: 407 Proxy Authentication Required");
        assert_eq!(auth.code, "proxy_auth_required");
        assert!(!auth.auth_expired);
        let refused = DownloadFailure::classify("ProxyError: connection refused https://user:secret@localhost:7890");
        assert_eq!(refused.code, "proxy_connection");
        assert!(!refused.message.contains("secret"));
        let platform = DownloadFailure::classify("ERROR: HTTP Error 429: Too Many Requests");
        assert_eq!(platform.code, "rate_limited");
    }

    #[test]
    fn bilibili_rejection_message_reports_the_actual_cookie_attempt() {
        let failure = DownloadFailure::classify("HTTP Error 412: Precondition Failed");
        assert!(failure.user_message(true, false).contains("未携带登录态"));
        assert!(failure.user_message(true, false).contains("设置 → B 站收藏"));
        assert!(failure.user_message(true, false).contains("登录不保证"));
        assert!(failure.user_message(true, true).contains("已携带登录态"));
        assert_eq!(failure.user_message(false, true), failure.message);
        let proxy = DownloadFailure::classify("ProxyError: Tunnel connection failed: 429 Too Many Requests");
        assert_eq!(proxy.user_message(true, true), proxy.message);
        assert_eq!(failure.retry_delay(0), None);
    }

    #[test]
    fn official_bilibili_business_errors_are_not_http_errors_or_expired_sessions() {
        for (output, api_code) in [
            (
                "ERROR: [BiliBili] BVtest: Unable to download video info: 352: 风控校验失败, please wait and try later",
                -352,
            ),
            (
                "ERROR: [bilibili] BVtest: Unable to download video info: 401: 非法访问, please wait and try later",
                -401,
            ),
            ("ERROR: [BiliBili] BVtest: Request is rejected by server (352)", -352),
            ("ERROR: [BiliBili] BVtest: Request is blocked by server (401)", -401),
        ] {
            let failure = DownloadFailure::classify(&format!("HTTP/2 200 OK\n{output}"));
            assert_eq!(failure.code, "bilibili_api_rejected", "{output}");
            assert_eq!(failure.api_code, Some(api_code));
            assert_eq!(failure.http_status, None);
            assert!(!failure.auth_expired);
            assert_eq!(failure.retry_delay(0), None);
            assert_eq!(failure.retry_delay(1), None);
        }
    }

    #[test]
    fn actual_http_and_explicit_login_errors_take_precedence_over_business_errors() {
        let business = "ERROR: [BiliBili] BVtest: Unable to download video info: 401: 非法访问";
        for (suffix, code, status, expired) in [
            ("HTTP Error 412: Precondition Failed", "platform_blocked", Some(412), false),
            ("HTTP Error 401: Unauthorized", "auth_required", Some(401), true),
            ("HTTP Error 503: Service Unavailable", "server_error", Some(503), false),
            ("Login required", "auth_required", None, true),
            ("Invalid cookies", "auth_expired", None, true),
        ] {
            let failure = DownloadFailure::classify(&format!("{business}\n{suffix}"));
            assert_eq!(failure.code, code);
            assert_eq!(failure.http_status, status);
            assert_eq!(failure.api_code, None);
            assert_eq!(failure.auth_expired, expired);
        }
        let proxy = DownloadFailure::classify(&format!(
            "{business}\nProxyError: Tunnel connection failed: 429 Too Many Requests"
        ));
        assert_eq!(proxy.code, "proxy_rate_limited");
        assert_eq!(proxy.api_code, None);
    }

    #[test]
    fn bilibili_http_200_risk_pages_and_extractor_errors_have_distinct_diagnostics() {
        for (signal, code) in [
            ("You have exceeded the rate limit. Try again later", "platform_rate_limited"),
            ("Unable to extract initial state", "extractor_changed"),
        ] {
            let failure = DownloadFailure::classify(&format!("HTTP/1.1 200 OK\nERROR: [BiliBili] BVtest: {signal}"));
            assert_eq!(failure.code, code);
            assert_eq!(failure.api_code, None);
            assert_eq!(failure.http_status, None);
            assert!(!failure.auth_expired);
            assert_eq!(failure.retry_delay(0), None);
        }
    }

    #[test]
    fn bilibili_signals_do_not_classify_other_extractors_or_unrelated_lines() {
        for signal in [
            "Unable to download video info: 352: 风控校验失败",
            "Request is blocked by server (401)",
            "You have exceeded the rate limit. Try again later",
            "Unable to extract initial state",
        ] {
            for output in [
                format!("ERROR: [OtherSite] id: {signal}"),
                format!("[BiliBili] earlier progress\nERROR: [OtherSite] {signal}"),
            ] {
                let failure = DownloadFailure::classify(&output);
                assert_eq!(failure.code, "download_failed", "{output}");
                assert_eq!(failure.api_code, None);
                assert!(!failure.message.contains("暂不兼容"));
            }
        }
    }

    #[test]
    fn bilibili_business_and_page_messages_report_cookie_use_without_exposing_output() {
        for signal in [
            "HTTP Error 567: Unknown Status secret",
            "Unable to download video info: 401: secret",
            "You have exceeded the rate limit. Try again later secret",
            "Unable to extract initial state secret",
        ] {
            let failure = DownloadFailure::classify(&format!(
                "ERROR: [BiliBili] BVtest: {signal} https://example.com/?SESSDATA=secret"
            ));
            assert!(failure.user_message(true, true).contains("已携带登录态"));
            assert!(failure.user_message(true, false).contains("未携带登录态"));
            assert_eq!(failure.user_message(false, true), failure.message);
            assert!(!format!("{failure:?}").contains("secret"));
            for authenticated in [true, false] {
                let message = failure.user_message(true, authenticated);
                assert!(!message.contains("secret"));
                assert!(!message.contains("https://"));
                assert!(!message.contains("SESSDATA"));
                assert!(!message.contains("必须登录"));
            }
        }
    }
}
