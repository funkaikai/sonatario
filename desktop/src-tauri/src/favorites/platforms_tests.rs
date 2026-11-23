use super::*;

#[test]
fn cookies_obey_domain_path_expiry_and_never_match_suffix_lookalikes() {
    let jar = concat!(
        "# Netscape HTTP Cookie File\n",
        ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tpersonal\n",
        "api.bilibili.com\tFALSE\t/x\tTRUE\t0\tapi_only\tallowed\n",
        "api.bilibili.com\tFALSE\t/x/v3\tTRUE\t0\tprecise\tfirst\n",
        "api.bilibili.com\tFALSE\t/x/v\tTRUE\t0\twrong_path\tno\n",
        "api.bilibili.com\tFALSE\t/\tTRUE\t1\texpired\tno\n",
        ".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tother_platform\n",
        "#HttpOnly_api.bilibili.com\tFALSE\t/\tTRUE\t0\tsecure\tyes\n",
    );
    let header = cookie_header(jar, &Url::parse("https://api.bilibili.com/x/v3/fav/resource/list").unwrap()).unwrap();
    let value = header.to_str().unwrap();
    assert!(header.is_sensitive());
    assert!(value.starts_with("precise=first; api_only=allowed; "));
    assert!(value.contains("SESSDATA=personal"));
    assert!(value.contains("secure=yes"));
    assert!(!value.contains("expired"));
    assert!(!value.contains("wrong_path"));
    assert!(!value.contains("other_platform"));
    assert!(cookie_header(jar, &Url::parse("https://notbilibili.com/x/v3/").unwrap()).is_err());
    assert!(cookie_header(jar, &Url::parse("http://api.bilibili.com/x/v3/").unwrap()).is_err());
}

#[test]
fn youtube_temp_jar_contains_only_valid_platform_cookies() {
    let session = Session {
        account_key: "not-a-cookie".into(),
        jar: concat!(
            ".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsession\n",
            ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tunrelated\n",
            ".youtube.com\tTRUE\t/\tTRUE\t1\texpired\tno\n",
            ".youtube.com\tTRUE\t/\tTRUE\t0\tbad;name\tno\n",
            ".youtube.com.attacker.test\tTRUE\t/\tTRUE\t0\tattack\tno\n",
        )
        .into(),
    };
    let jar = youtube_jar(&session).unwrap();
    assert!(jar.contains("\tSID\tsession\n"));
    assert!(!jar.contains("unrelated"));
    assert!(!jar.contains("expired"));
    assert!(!jar.contains("bad;name"));
    assert!(!jar.contains("attack"));
}

#[test]
fn values_are_bounded_and_missing_metadata_is_not_fabricated() {
    assert_eq!(title("\nHello\0", "fallback"), "Hello");
    assert_eq!(title("\0 \n", "fallback"), "fallback");
    assert_eq!(duration(Some(f64::INFINITY)), None);
    assert_eq!(duration(Some(-1.0)), None);
    assert!(numeric_id("12345678901234567890"));
    assert!(!numeric_id("0"));
    assert!(!numeric_id("1/../../other"));
}
