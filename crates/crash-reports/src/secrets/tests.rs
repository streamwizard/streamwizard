use super::*;

const HEX: &str = "9f2c4b7a1d3e5f60718293a4b5c6d7e8";
const UUID: &str = "0b8f6c1e-3a52-4d7b-9e10-5c2f7a8b9d01";

#[test]
fn hides_a_key_or_a_token_anywhere() {
    for secret in [
        HEX,
        "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl-X_9",
        "kY3/f8Zq0aXbW5+cD9eR1tUvLmN2oPqRsT4uVwXyZ6A=",
        "dGhpc2lzYXNlY3JldA0123/abc/def==",
    ] {
        let text = mask(&format!("no feed for {secret}, closing"));
        assert!(text.contains("[secret], closing"), "{text}");
        assert!(!text.contains("def="), "{text}");
    }
}

#[test]
fn hides_the_value_of_a_secret_name_whatever_it_looks_like() {
    for text in [
        "stream_key=hunter",
        "streamKey: hunter",
        r#"{"stream_key":"hunter","#,
        r#"Settings { passphrase: Some("hunter"), latency: 3 }"#,
        "Authorization: Bearer hunter",
        "bearer hunter",
        "srt://host:9000?streamid=hunter",
        "srt://host:9000?streamid=#!::r=hunter,m=request",
        "streamid=#!::u=me,r=x KMS_CLIENT_SECRET = hunter",
    ] {
        let masked = mask(text);
        assert!(!masked.contains("hunter"), "{masked}");
        assert!(masked.contains("[secret]"), "{masked}");
    }
}

#[test]
fn hides_ip_addresses() {
    assert_eq!(mask("peer 192.0.2.7:9000 left"), "peer [ip]:9000 left");
    assert_eq!(mask("from 192.0.2.7."), "from [ip]");
    assert_eq!(mask("peer [2001:db8::1]:9000"), "peer [[ip]]:9000");
}

#[test]
fn keeps_what_an_error_is_understood_by() {
    for text in [
        "the runner task ended; exiting so the container restarts",
        "called `Option::unwrap()` on a `None` value",
        "index out of bounds: the len is 3 but the index is 12",
        "no streamid (set the output key as SRT stream ID)",
        "feed::add failed after 1500 ms",
        "https://api.example.com/internal/ingest answered 503",
        "NODE_ENV must be set",
        "größe 12 ✓",
        "",
    ] {
        assert_eq!(mask(text), text);
    }
    let text = format!("user {UUID} has no engine");
    assert_eq!(mask(&text), text);
}
