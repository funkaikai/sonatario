use super::*;
use serde_json::{json, Value};

#[test]
fn private_configuration_roundtrips_without_symlink_or_size_escape() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap().join("content-share");
    let mut config = configuration::load(&root).unwrap();
    assert!(config.path.starts_with("/vibe-"));
    assert!(config.token.is_empty());
    config.token = "test-token-for-only-local-tests".into();
    configuration::save(&root, &config).unwrap();
    let saved = configuration::load(&root).unwrap();
    assert_eq!(saved.path, config.path);
    assert_eq!(saved.token, config.token);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{symlink, PermissionsExt};
        assert_eq!(std::fs::metadata(&root).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(
            std::fs::metadata(root.join("connection.json")).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let other = temp.path().join("elsewhere");
        std::fs::write(&other, "unrelated").unwrap();
        std::fs::remove_file(root.join("connection.json")).unwrap();
        symlink(&other, root.join("connection.json")).unwrap();
        assert!(configuration::load(&root).is_err());
        assert!(configuration::save(&root, &config).is_err());
        assert_eq!(std::fs::read_to_string(other).unwrap(), "unrelated");
    }
}

#[test]
fn token_validation_and_configuration_errors_never_echo_secrets() {
    for token in ["short", "has a space in token", "secret-token-header\r\n"] {
        let error = configuration::validate_token(token).unwrap_err();
        assert!(!serde_json::to_string(&error).unwrap().contains(token));
    }
    assert!(configuration::validate_token("").is_ok());
}

#[test]
fn startup_checks_only_existing_configuration_and_reuses_the_same_path_and_token() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap().join("content-share");
    assert!(configuration::load_existing(&root).unwrap().is_none());
    assert!(!root.exists());
    let mut config = configuration::load(&root).unwrap();
    config.token = "only-a-local-configuration-fixture".into();
    configuration::save(&root, &config).unwrap();
    let restored = configuration::load_existing(&root).unwrap().unwrap();
    assert_eq!(restored.path, config.path);
    assert_eq!(restored.token, config.token);
}

#[test]
fn batch_targets_are_explicit_bounded_unique_platforms_and_always_drafts() {
    let platforms = vec![SharePlatform::Csdn, SharePlatform::Zhihu, SharePlatform::Juejin];
    let request = protocol::drafts_request(
        DraftArticle {
            title: "标题".into(),
            text: "正文".into(),
        },
        platforms.clone(),
    )
    .unwrap();
    let payload = serde_json::to_value(request).unwrap();
    assert_eq!(payload["platforms"], json!(["csdn", "zhihu", "juejin"]));
    assert_eq!(payload["draftOnly"], true);
    assert_eq!(
        serde_json::from_value::<SharePlatform>(json!("zhihu")).unwrap(),
        SharePlatform::Zhihu
    );
    assert!(serde_json::from_value::<SharePlatform>(json!("other")).is_err());
    for invalid in [vec![], vec![SharePlatform::Csdn; 2], vec![SharePlatform::Csdn; 4]] {
        assert_eq!(
            protocol::validate_platforms(&invalid).unwrap_err().code,
            "share_invalid_platforms"
        );
    }
    assert!(protocol::validate_platforms(&platforms).is_ok());
}

#[test]
fn only_csdn_drafts_and_literal_content_are_sent() {
    let params = protocol::draft_request(DraftArticle {
        title: "  阅读稿  ".into(),
        text: "<script>run()</script>\n\n![pic](https://evil.example/image)\n**粗体**".into(),
    })
    .unwrap();
    let payload = serde_json::to_value(params).unwrap();
    assert_eq!(payload["platforms"], json!(["csdn"]));
    assert_eq!(payload["draftOnly"], true);
    assert_eq!(payload["article"]["title"], "阅读稿");
    let markdown = payload["article"]["markdown"].as_str().unwrap();
    assert!(markdown.contains("&lt;script&gt;"));
    assert!(markdown.contains("\\!\\[pic\\]\\(https\\:\\/\\/evil\\.example\\/image\\)"));
    assert!(!markdown.contains("![pic]"));
    let html = payload["article"]["content"].as_str().unwrap();
    assert!(html.contains("&lt;script&gt;run()&lt;/script&gt;"));
    assert!(!html.contains("<script>"));
    assert!(!html.contains("<img"));
    assert_eq!(payload.as_object().unwrap().len(), 3);
}

#[test]
fn title_and_body_are_bounded_and_required() {
    for (title, text) in [
        ("".into(), "正文".into()),
        ("a".repeat(101), "正文".into()),
        ("标题\nmore".into(), "正文".into()),
        ("标题".into(), " ".into()),
        ("标题".into(), "a".repeat(1024 * 1024 + 1)),
    ] {
        assert!(protocol::draft_request(DraftArticle { title, text }).is_err());
    }
    assert!(protocol::draft_request(DraftArticle {
        title: "中".repeat(100),
        text: "正文".into()
    })
    .is_ok());
}

fn result(url: &str) -> Value {
    json!({"results": [{"platform":"csdn","success":true,"draftOnly":true,"postUrl":url}], "syncId":"123"})
}

#[test]
fn only_confirmed_csdn_edit_urls_count_as_success() {
    let url = "https://editor.csdn.net/md?articleId=12345";
    assert_eq!(protocol::draft_result(result(url)).unwrap().draft_url, url);
    assert!(protocol::draft_result(result(url)["results"].clone()).is_ok());
    for url in [
        "http://editor.csdn.net/md?articleId=123",
        "https://editor.csdn.net.evil.example/md?articleId=123",
        "https://editor.csdn.net@evil.example/md?articleId=123",
        "https://editor.csdn.net:443/md?articleId=123",
        "https://editor.csdn.net/md?articleId=123&publish=true",
        "https://editor.csdn.net/md?articleId=abc",
        "https://editor.csdn.net/md?articleId=123#fragment",
        "https://blog.csdn.net/user/article/details/123",
    ] {
        assert_eq!(
            protocol::draft_result(result(url)).err().unwrap().code,
            "share_result_uncertain",
            "{url}"
        );
    }
    for field in ["success", "draftOnly"] {
        let mut response = result(url);
        response["results"][0][field] = json!(false);
        assert!(protocol::draft_result(response).is_err());
    }
    let mut wrong_platform = result(url);
    wrong_platform["results"][0]["platform"] = json!("zhihu");
    assert!(protocol::draft_result(wrong_platform).is_err());
    assert!(protocol::draft_result(json!({"results":[]})).is_err());
}

#[test]
fn each_platform_requires_its_exact_numeric_draft_editor_link() {
    let urls = [
        (SharePlatform::Csdn, "https://editor.csdn.net/md?articleId=123"),
        (SharePlatform::Zhihu, "https://zhuanlan.zhihu.com/p/123/edit"),
        (SharePlatform::Juejin, "https://juejin.cn/editor/drafts/123"),
    ];
    for (platform, url) in urls {
        for (other, _) in urls {
            assert_eq!(protocol::valid_platform_draft_url(other, url), platform == other);
        }
        for invalid in [
            url.replace("https://", "http://"),
            url.replacen(".com", ".com.evil.example", 1)
                .replace(".cn/", ".cn.evil.example/"),
            url.replace("123", "abc"),
            url.replace("123", "%31%32%33"),
            format!("{url}#fragment"),
            format!("{url}&publish=true"),
        ] {
            // CSDN uses .net, so exercise the generic suffix validation separately below.
            if invalid != url {
                assert!(!protocol::valid_platform_draft_url(platform, &invalid), "{invalid}");
            }
        }
    }
    for url in [
        "https://zhuanlan.zhihu.com:443/p/123/edit",
        "https://zhuanlan.zhihu.com/p/123/edit?publish=true",
        "https://zhuanlan.zhihu.com/p/123",
        "https://user@zhuanlan.zhihu.com/p/123/edit",
        "https://juejin.cn/editor/drafts/123/",
        "https://juejin.cn/editor/drafts/123?publish=true",
        "https://juejin.cn/post/123",
    ] {
        assert!(!protocol::valid_platform_draft_url(SharePlatform::Zhihu, url));
        assert!(!protocol::valid_platform_draft_url(SharePlatform::Juejin, url));
    }
}

#[test]
fn batch_results_keep_successes_when_other_destinations_are_missing_malformed_or_failed() {
    let platforms = [SharePlatform::Csdn, SharePlatform::Zhihu, SharePlatform::Juejin];
    for broken in [
        json!(null),
        json!({"platform":"zhihu","success":false,"error":"private adapter diagnostic"}),
        json!({"platform":"zhihu","success":"invalid","draftOnly":true}),
        json!({"platform":"zhihu","success":true,"draftOnly":false,"postUrl":"https://zhuanlan.zhihu.com/p/2/edit"}),
    ] {
        let response = json!({"results":[
            {"platform":"juejin","success":true,"draftOnly":true,"postUrl":"https://juejin.cn/editor/drafts/3"},
            broken,
            {"platform":"csdn","success":true,"draftOnly":true,"postUrl":"https://editor.csdn.net/md?articleId=1"}
        ]});
        let results = serde_json::to_value(protocol::drafts_result(response, &platforms)).unwrap();
        assert_eq!(results[0]["platform"], "csdn");
        assert_eq!(results[0]["status"], "saved");
        assert_eq!(results[1]["platform"], "zhihu");
        assert_eq!(results[1]["status"], "uncertain");
        assert_eq!(results[2]["status"], "saved");
        assert!(!results.to_string().contains("private adapter"));
    }
    let duplicate = json!({"results":[
        {"platform":"zhihu","success":true,"draftOnly":true,"postUrl":"https://zhuanlan.zhihu.com/p/2/edit"},
        {"platform":"zhihu","success":true,"draftOnly":true,"postUrl":"https://zhuanlan.zhihu.com/p/3/edit"},
        {"platform":"csdn","success":true,"draftOnly":true,"postUrl":"https://editor.csdn.net/md?articleId=1"}
    ]});
    let results = serde_json::to_value(protocol::drafts_result(duplicate, &platforms)).unwrap();
    assert_eq!(results[0]["status"], "saved");
    assert_eq!(results[1]["status"], "uncertain");
    assert_eq!(results[2]["status"], "uncertain");
    assert_eq!(
        protocol::response_error(protocol::ResponseError { code: 403 }, true).code,
        "share_result_uncertain"
    );
}

#[test]
fn auth_contract_does_not_accept_malformed_or_unbounded_account_data() {
    let auth = protocol::auth_result(json!({"isAuthenticated":true,"username":"测试用户","avatar":"https://ignored"})).unwrap();
    assert!(auth.authenticated);
    assert_eq!(auth.username.as_deref(), Some("测试用户"));
    assert!(
        protocol::auth_result(json!({"isAuthenticated":false,"username":"not-signed-in"}))
            .unwrap()
            .username
            .is_none()
    );
    assert!(protocol::auth_result(json!({"authenticated":true})).is_err());
    assert_eq!(
        protocol::auth_result(json!({"isAuthenticated":true,"username":"x".repeat(200)}))
            .unwrap()
            .username
            .unwrap()
            .len(),
        100
    );
}
