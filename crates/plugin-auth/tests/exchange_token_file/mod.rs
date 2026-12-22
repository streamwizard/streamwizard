// SPDX-License-Identifier: MIT
use super::*;

// ---- the token file ------------------------------------------------------

static DIR_SEQ: AtomicUsize = AtomicUsize::new(0);

/// A fresh directory under the target's tmp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let p = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!(
            "plugin-auth-{}-{}",
            std::process::id(),
            DIR_SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }

    fn file(&self, name: &str, text: &str, mode: u32) -> PathBuf {
        let p = self.0.join(name);
        fs::write(&p, text).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(mode)).unwrap();
        p
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn load(path: &Path) -> Result<Token, TokenError> {
    FileTokenSource::new(path).load()
}

#[test]
fn token_file_rules() {
    let d = TempDir::new();
    assert_eq!(
        load(&d.0.join("missing")).unwrap_err(),
        TokenError::MissingFile
    );
    for mode in [0o600, 0o400] {
        let p = d.file(&format!("ok{mode:o}"), TOKEN, mode);
        assert!(load(&p).is_ok(), "{mode:o}");
    }
    for mode in [0o640, 0o604, 0o620, 0o601, 0o644, 0o440] {
        let p = d.file(&format!("open{mode:o}"), TOKEN, mode);
        assert_eq!(
            load(&p).unwrap_err(),
            TokenError::PermissionsTooOpen,
            "{mode:o}"
        );
    }
    let p = d.file("newline", &format!("{TOKEN}\n"), 0o600);
    assert!(load(&p).is_ok());
    let p = d.file("crlf", &format!("{TOKEN}\r\n"), 0o400);
    assert!(load(&p).is_ok());
    for (name, text) in [
        ("short", &TOKEN[..40]),
        ("empty", ""),
        ("prefix", "swlx_Q0ZHSEpLTE1OUFFSU1RVVldYWVpbXF1eX2BhYmNkZWY"),
        ("lead", &*format!(" {TOKEN}")),
        ("two", &*format!("{TOKEN}\n{TOKEN}\n")),
    ] {
        let p = d.file(name, text, 0o600);
        assert_eq!(load(&p).unwrap_err(), TokenError::BadFormat, "{name}");
    }
    let p = d.file("big", &"A".repeat(600), 0o600);
    assert_eq!(load(&p).unwrap_err(), TokenError::TooLarge);
    let p = d.0.join("dir");
    fs::create_dir(&p).unwrap();
    fs::set_permissions(&p, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(load(&p).unwrap_err(), TokenError::NotRegularFile);
    // A FIFO must not block the open.
    let p = d.0.join("fifo");
    let ok = std::process::Command::new("mkfifo")
        .arg("-m")
        .arg("600")
        .arg(&p)
        .status()
        .unwrap()
        .success();
    assert!(ok, "mkfifo");
    assert_eq!(load(&p).unwrap_err(), TokenError::NotRegularFile);
    // A symlink to a good file is followed; the mode of the target counts.
    let target = d.file("target", TOKEN, 0o600);
    let link = d.0.join("link");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    assert!(load(&link).is_ok());
    fs::set_permissions(&target, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(load(&link).unwrap_err(), TokenError::PermissionsTooOpen);
}

#[test]
fn token_file_errors_come_before_any_connection() {
    let d = TempDir::new();
    let target = TcpListener::bind("127.0.0.1:0").unwrap();
    target.set_nonblocking(true).unwrap();
    let url = format!("http://{}", target.local_addr().unwrap());
    let p = d.file("open", TOKEN, 0o644);
    let c = Client::new(Config::new(Some(&url), false, Some(&p))).unwrap();
    assert_eq!(
        c.create_session().unwrap_err(),
        Error::Token(TokenError::PermissionsTooOpen)
    );
    let c = Client::new(Config::new(Some(&url), false, Some(&d.0.join("missing")))).unwrap();
    assert_eq!(
        c.create_session().unwrap_err(),
        Error::Token(TokenError::MissingFile)
    );
    assert_eq!(
        c.renew_session(1).unwrap_err(),
        Error::Token(TokenError::MissingFile)
    );
    assert_eq!(
        c.end_session(1).unwrap_err(),
        Error::Token(TokenError::MissingFile)
    );
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(
        target.accept().map(|_| ()).unwrap_err().kind(),
        ErrorKind::WouldBlock
    );
}

#[test]
fn token_file_is_read_at_each_call() {
    let d = TempDir::new();
    let p = d.file("token", &format!("{TOKEN}\n"), 0o600);
    let m = Mock::start(vec![
        Reply::Bytes(json(201, &session_json(|_| {}))),
        Reply::Bytes(json(
            200,
            r#"{"session_id":"00000000000000a1","expires_at":"2026-11-28T10:00:00.000Z","expires_in":86400}"#,
        )),
        Reply::Bytes(response(204, &[], b"")),
        Reply::Bytes(json(401, "{}")),
    ]);
    let c = Client::new(Config::new(Some(&m.url()), false, Some(&p))).unwrap();
    let s = c.create_session().unwrap();
    assert_eq!(
        m.request().header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );

    // The container replaces the token: the next call uses the new one.
    d.file("token", TOKEN_B, 0o600);
    c.renew_session(s.session_id).unwrap();
    assert_eq!(
        m.request().header("authorization"),
        Some(&*format!("Bearer {TOKEN_B}"))
    );

    d.file("token", TOKEN, 0o400);
    c.end_session(s.session_id).unwrap();
    assert_eq!(
        m.request().header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );

    // A 401 never deletes or changes the file (forget is a no-op).
    assert_eq!(c.create_session().unwrap_err(), Error::Unauthorized);
    assert_eq!(fs::read_to_string(&p).unwrap(), TOKEN);
}
