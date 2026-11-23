use super::*;

fn configured(protocol: &str, host: &str, port: &str) -> MediaProxyConfig {
    MediaProxyConfig {
        enabled: true,
        protocol: protocol.to_string(),
        host: host.to_string(),
        port: port.to_string(),
    }
}

#[test]
fn defaults_to_direct_without_a_prepopulated_proxy() {
    let config = MediaProxyConfig::default();
    assert_eq!(config.proxy_url().unwrap(), None);
    assert!(!config.enabled);
    assert_eq!(config.protocol, "http");
    assert!(config.host.is_empty());
    assert!(config.port.is_empty());
    assert_eq!(serde_json::from_str::<MediaProxyConfig>("{}").unwrap(), config);
}

#[test]
fn proxy_urls_support_both_protocols_and_ip_families() {
    for (protocol, host, port, expected) in [
        ("http", "127.0.0.1", "8800", "http://127.0.0.1:8800"),
        ("socks5", "192.168.2.10", "65535", "socks5://192.168.2.10:65535"),
        ("http", "::1", "1", "http://[::1]:1"),
        ("socks5", "2001:db8::1", "1080", "socks5://[2001:db8::1]:1080"),
        (" HTTP ", " 127.0.0.1 ", " 8800 ", "http://127.0.0.1:8800"),
    ] {
        assert_eq!(
            configured(protocol, host, port).proxy_url().unwrap().as_deref(),
            Some(expected)
        );
    }
}

#[test]
fn disabling_preserves_valid_inputs_and_allows_incomplete_inputs() {
    for (host, port) in [("127.0.0.1", "8800"), ("", ""), ("127.0.0.1", ""), ("", "8800")] {
        let config = MediaProxyConfig {
            enabled: false,
            ..configured("socks5", host, port)
        };
        assert_eq!(config.validated().unwrap(), config);
        assert_eq!(config.proxy_url().unwrap(), None);
    }
}

#[test]
fn rejects_urls_credentials_domains_and_invalid_ports_without_echoing_them() {
    for host in [
        "",
        "localhost",
        "proxy.example",
        "http://127.0.0.1",
        "user:secret@127.0.0.1",
        "127.0.0.1:8800",
        "127.0.0.1/path",
        "fe80::1%en0",
        "[::1]",
        "127.1",
        "2130706433",
        "0127.0.0.1",
    ] {
        let error = configured("http", host, "8800").proxy_url().unwrap_err().to_string();
        assert!(error.contains("地址"));
        assert!(!error.contains("secret"));
    }
    for port in ["", "0", "65536", "-1", "+1", "1.5", "8800/path", "secret", "１２３"] {
        let error = configured("http", "127.0.0.1", port).proxy_url().unwrap_err().to_string();
        assert!(error.contains("端口"));
        assert!(!error.contains("secret"));
    }
    for protocol in ["", "https", "socks4", "http://secret"] {
        assert!(configured(protocol, "127.0.0.1", "8800").proxy_url().is_err());
        assert!(MediaProxyConfig {
            enabled: false,
            ..configured(protocol, "", "")
        }
        .proxy_url()
        .is_err());
    }
}
