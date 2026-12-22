use super::*;

const SECRET_B64: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

fn p() -> &'static Path {
    Path::new("dev.json")
}

#[test]
fn parses_entries() {
    let json = format!(
        r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":["out-1","out-2"]}},
           {{"session_id":"00000000000000a2","secret":"{SECRET_B64}","output_keys":[],"latency_ms":150}}]"#
    );
    let s = parse(p(), json.as_bytes()).unwrap();
    assert_eq!(s.len(), 2);
    assert_eq!(s[0].id.get(), 0xa1);
    assert_eq!(s[0].latency_ms, None);
    assert_eq!(s[1].latency_ms, Some(150));
    assert_eq!(
        s[0].output_keys,
        [
            OutputKey::new("out-1").unwrap(),
            OutputKey::new("out-2").unwrap()
        ]
    );
    assert!(s[1].output_keys.is_empty());
    assert_eq!(s[0].created_at, None);
    let dbg = format!("{s:?}");
    assert!(!dbg.contains("out-1") && !dbg.contains(SECRET_B64), "{dbg}");
    let derived = s.into_iter().next().unwrap().derive();
    assert_eq!(derived.keys.sealer.role(), Role::PluginServer);
}

#[test]
fn errors_carry_no_secret_or_key() {
    let bad_secret =
        r#"[{"session_id":"00000000000000a1","secret":"c2VjcmV0LXZhbHVl","output_keys":[]}]"#;
    let bad_key = format!(
        r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":["has space-key"]}}]"#
    );
    let wrong_type =
        r#"[{"session_id":"00000000000000a1","secret":"x","output_keys":"secret-key-value"}]"#;
    let dup = format!(
        r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[]}},
           {{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[]}}]"#
    );
    for (json, want) in [
        (bad_secret.to_owned(), "secret must be"),
        (bad_key, "output keys must be"),
        (wrong_type.to_owned(), "line 1"),
        (dup, "duplicate"),
        (
            r#"[{"session_id":"0000000000000000","secret":"x","output_keys":[]}]"#.to_owned(),
            "session_id",
        ),
        (
            r#"[{"session_id":"00000000000000a1","secret":"x"}]"#.to_owned(),
            "not valid JSON",
        ),
        (
            format!(
                r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[],"latency_ms":50}}]"#
            ),
            "latency_ms must be 100..=2000",
        ),
        (
            format!(
                r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[],"latency_ms":2001}}]"#
            ),
            "latency_ms must be 100..=2000",
        ),
        (
            format!(
                r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[],"latency_ms":"300"}}]"#
            ),
            "not valid JSON",
        ),
    ] {
        let e = crate::error_chain(&parse(p(), json.as_bytes()).unwrap_err());
        assert!(e.contains(want), "{e}");
        for secret in ["c2VjcmV0", "has space", "secret-key-value", SECRET_B64] {
            assert!(!e.contains(secret), "{e}");
        }
    }
}

#[test]
fn created_at_is_parsed_like_a_phone_session() {
    let one = |created: &str| {
        format!(
            r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":[]{created}}}]"#
        )
    };
    let s = parse(
        p(),
        one(r#","created_at":"2026-11-23T21:04:05.123Z""#).as_bytes(),
    )
    .unwrap();
    let t = s[0].created_at.unwrap();
    assert_eq!(t.unix_timestamp(), 1_795_467_845);
    assert_eq!(t.millisecond(), 123);
    let s = parse(
        p(),
        one(r#","created_at":"2026-11-23T22:04:05.5+01:00""#).as_bytes(),
    )
    .unwrap();
    assert_eq!(s[0].created_at.unwrap().unix_timestamp(), 1_795_467_845);
    assert_eq!(parse(p(), one("").as_bytes()).unwrap()[0].created_at, None);
    assert_eq!(
        parse(p(), one(r#","created_at":null"#).as_bytes()).unwrap()[0].created_at,
        None
    );
    for bad in [
        r#","created_at":"yesterday""#,
        r#","created_at":"2026-11-23""#,
    ] {
        let e = crate::error_chain(&parse(p(), one(bad).as_bytes()).unwrap_err());
        assert!(e.contains("created_at must be an RFC 3339 time"), "{e}");
        assert!(!e.contains(SECRET_B64), "{e}");
    }
    let e = parse(p(), one(r#","created_at":5"#).as_bytes()).unwrap_err();
    assert!(matches!(e, DevSessionsError::Json { .. }), "{e}");
}

/// A 0600 dev sessions file in its own directory; removed on drop.
struct File {
    dir: PathBuf,
    path: PathBuf,
}

impl File {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("swl-dev-sessions-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("plugin-sessions.json");
        Self { dir, path }
    }

    /// Writes `(id, created_at)` entries (`None`: no field).
    fn write(&self, entries: &[(u64, Option<OffsetDateTime>)]) {
        let list: Vec<serde_json::Value> = entries
            .iter()
            .map(|&(id, created)| {
                let mut e = serde_json::json!({
                    "session_id": format!("{id:016x}"),
                    "secret": SECRET_B64,
                    "output_keys": ["out-1"],
                });
                if let Some(c) = created {
                    e["created_at"] = c.format(&Rfc3339).unwrap().into();
                }
                e
            })
            .collect();
        let tmp = self.dir.join("tmp.json");
        std::fs::write(&tmp, serde_json::Value::from(list).to_string()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::rename(&tmp, &self.path).unwrap();
    }
}

impl Drop for File {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn id(n: u64) -> SessionId {
    SessionId::new(n).unwrap()
}

fn found(l: Lookup) -> Option<u64> {
    match l {
        Lookup::Found(s) => Some(s.id.get()),
        _ => None,
    }
}

#[test]
fn only_entries_created_after_the_start_get_keys() {
    let f = File::new("start");
    let start = OffsetDateTime::now_utc();
    let ms = Duration::from_millis(1);
    f.write(&[
        (0xa1, Some(start - Duration::from_secs(10))), // the old process's
        (0xa2, None),                                  // no created_at
        (0xa3, Some(start)),                           // at the start: fine
        (0xa4, Some(start + ms)),
        (0xa5, Some(start - ms)), // 1 ms before: refused, no margin
    ]);
    let stats = Arc::new(ServerStats::default());
    let mut src = DevSessionSource::new(f.path.clone(), start, stats.clone());
    let t0 = Instant::now();
    let mut ids: Vec<u64> = src.load_all().unwrap().iter().map(|s| s.id.get()).collect();
    ids.sort_unstable();
    assert_eq!(ids, [0xa3, 0xa4]);
    let s = stats.snapshot();
    assert_eq!(s.plugin_sessions_before_start, 3, "{s:?}");
    assert_eq!(s.plugin_dev_rereads, 0, "the start read is no re-read");
    // Refused and used ids are never derived, and cause no read.
    let later = t0 + Duration::from_secs(5);
    for n in [0xa1, 0xa2, 0xa3, 0xa4, 0xa5] {
        assert!(matches!(src.lookup(id(n), later), Lookup::Spent), "{n:x}");
    }
    assert_eq!(stats.snapshot().plugin_dev_rereads, 0);
    // Rewritten with a new created_at, a refused id stays refused.
    f.write(&[(0xa1, Some(start + Duration::from_secs(1)))]);
    assert!(matches!(src.lookup(id(0xa1), later), Lookup::Spent));
    assert_eq!(
        stats.snapshot().plugin_sessions_before_start,
        3,
        "once per id"
    );
}

#[test]
fn a_new_entry_is_picked_up_at_most_one_read_per_second() {
    let f = File::new("lazy");
    f.write(&[]);
    let start = OffsetDateTime::now_utc();
    let stats = Arc::new(ServerStats::default());
    let mut src = DevSessionSource::new(f.path.clone(), start, stats.clone());
    let t0 = Instant::now();
    assert!(src.load_all().unwrap().is_empty());
    let s = Duration::from_secs(1);

    // The first unknown id reads at once (the start read does not
    // count); within a second of it, no read.
    assert!(matches!(src.lookup(id(0xb1), t0), Lookup::NotFound));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 1);
    f.write(&[
        (0xb1, Some(OffsetDateTime::now_utc())),
        (0xb2, Some(OffsetDateTime::now_utc())),
    ]);
    assert!(matches!(
        src.lookup(id(0xb1), t0 + s / 2),
        Lookup::RateLimited
    ));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 1);
    // Written now: the next allowed read finds it.
    assert_eq!(found(src.lookup(id(0xb1), t0 + s)), Some(0xb1));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 2);
    // A flood of datagrams for an id that is not there: one read per
    // second.
    for i in 0..100 {
        let l = src.lookup(id(0xbb), t0 + s + Duration::from_millis(i * 10));
        assert!(matches!(l, Lookup::RateLimited), "{l:?}");
    }
    assert!(matches!(src.lookup(id(0xbb), t0 + 2 * s), Lookup::NotFound));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 3);
    // The other new entry comes with its own datagram, from the last
    // read (no re-read).
    assert_eq!(found(src.lookup(id(0xb2), t0 + 3 * s)), Some(0xb2));
    // Keys once per id: used ids are never derived again.
    assert!(matches!(src.lookup(id(0xb1), t0 + 5 * s), Lookup::Spent));
    assert!(matches!(src.lookup(id(0xb2), t0 + 5 * s), Lookup::Spent));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 3);
    // An old entry found on a re-read is refused like a spent id.
    f.write(&[(0xb3, Some(start - Duration::from_secs(1)))]);
    assert!(matches!(src.lookup(id(0xb3), t0 + 6 * s), Lookup::Spent));
    assert!(matches!(src.lookup(id(0xb3), t0 + 9 * s), Lookup::Spent));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 4);
    assert_eq!(stats.snapshot().plugin_sessions_before_start, 1);
}

/// Unknown ids that take every re-read do not starve a real one: an id in
/// the file at the last read is served from memory (SWIRL-503).
#[test]
fn a_real_id_is_served_although_junk_ids_take_the_reread() {
    let f = File::new("starve");
    f.write(&[]);
    let stats = Arc::new(ServerStats::default());
    let mut src = DevSessionSource::new(f.path.clone(), OffsetDateTime::now_utc(), stats.clone());
    let t0 = Instant::now();
    src.load_all().unwrap();
    f.write(&[(0xd1, Some(OffsetDateTime::now_utc()))]);
    // A junk id takes the re-read that sees the new entry...
    assert!(matches!(src.lookup(id(0xdd), t0), Lookup::NotFound));
    // ...and the real id, within the same second, still gets its keys.
    assert_eq!(found(src.lookup(id(0xd1), t0)), Some(0xd1));
    assert_eq!(stats.snapshot().plugin_dev_rereads, 1);
    // Used: gone from memory.
    assert!(matches!(src.lookup(id(0xd1), t0), Lookup::Spent));
}

#[test]
fn a_broken_file_later_is_not_found_and_heals() {
    let f = File::new("broken");
    f.write(&[]);
    let stats = Arc::new(ServerStats::default());
    let start = OffsetDateTime::now_utc();
    let mut src = DevSessionSource::new(f.path.clone(), start, stats);
    let t0 = Instant::now();
    src.load_all().unwrap();
    std::fs::write(&f.path, "not json").unwrap();
    let s = Duration::from_secs(1);
    assert!(matches!(src.lookup(id(0xc1), t0 + s), Lookup::NotFound));
    f.write(&[(0xc1, Some(OffsetDateTime::now_utc()))]);
    assert_eq!(found(src.lookup(id(0xc1), t0 + 2 * s)), Some(0xc1));
}

#[cfg(unix)]
#[test]
fn refuses_group_or_world_readable_files() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("swl-dev-sessions-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("plugin-sessions.json");
    let json = format!(
        r#"[{{"session_id":"00000000000000a1","secret":"{SECRET_B64}","output_keys":["out-1"]}}]"#
    );
    std::fs::write(&file, json).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(
        load(&file),
        Err(DevSessionsError::Permissions { mode: 0o644, .. })
    ));
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(load(&file).unwrap().len(), 1);
    assert!(matches!(
        load(&dir.join("missing.json")),
        Err(DevSessionsError::Read { .. })
    ));
    let _ = std::fs::remove_dir_all(&dir);
}
