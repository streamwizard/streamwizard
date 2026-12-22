// SPDX-License-Identifier: MIT
//! The plugin token (`swlp_` + 32 random bytes as base64url, architecture
//! §11.2) and where it comes from. Built now: the cloud file named by
//! `SWL_PLUGIN_TOKEN_FILE` (plan §8). The OS stores of SWIRL-224 (on hold)
//! become further [`TokenSource`]s.

use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use zeroize::Zeroizing;

use crate::error::{MAX_TOKEN_FILE_BYTES, TokenError};

const PREFIX: &str = "swlp_";
/// `swlp_` + 43 base64url characters (32 bytes, no padding).
const TOKEN_LEN: usize = PREFIX.len() + 43;

/// A plugin token, in zeroizing memory. Never printed: `Debug` shows
/// `Token(<redacted>)` and there is no `Display`.
pub struct Token(Zeroizing<String>);

impl Token {
    /// Checks the format (`swlp_` + 43 base64url characters, trailing
    /// whitespace and newlines trimmed). The check also keeps control
    /// characters out of the `Authorization` header.
    pub fn parse(text: &str) -> Result<Token, TokenError> {
        let t = text.trim_end();
        let ok = t.len() == TOKEN_LEN
            && t.starts_with(PREFIX)
            && t.as_bytes()[PREFIX.len()..]
                .iter()
                .all(|&b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !ok {
            return Err(TokenError::BadFormat);
        }
        Ok(Token(Zeroizing::new(t.to_owned())))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(<redacted>)")
    }
}

/// Where the client gets its token, once per exchange (create, renew,
/// end). Implementations must not cache what they cannot keep safe.
pub trait TokenSource: Send + Sync {
    /// Loads the token for one exchange.
    fn load(&self) -> Result<Token, TokenError>;

    /// Called after a 401 (the token is dead): a source that stores the
    /// token deletes it. The default does nothing.
    fn forget(&self) {}
}

/// The cloud token file (`SWL_PLUGIN_TOKEN_FILE`, plan §8): read at each
/// exchange, never written, never cached between calls. Refused when it is
/// not a regular file, when group or others have any permission bit
/// (checked on the opened file, not the path), or when it is larger than
/// [`MAX_TOKEN_FILE_BYTES`](crate::error::MAX_TOKEN_FILE_BYTES).
/// [`TokenSource::forget`] is a no-op: the file belongs to the container's
/// entrypoint, and obs-instance-manager replaces the token.
#[derive(Debug, Clone)]
pub struct FileTokenSource {
    path: PathBuf,
}

impl FileTokenSource {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl TokenSource for FileTokenSource {
    fn load(&self) -> Result<Token, TokenError> {
        read_token_file(&self.path)
    }
}

fn open_no_block(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    // A FIFO in place of the file would block the open until a writer
    // comes; non-blocking, the open returns and the type check refuses it.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut opts, libc::O_NONBLOCK);
    opts.open(path)
}

fn read_token_file(path: &Path) -> Result<Token, TokenError> {
    let mut file = open_no_block(path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => TokenError::MissingFile,
        _ => TokenError::Io,
    })?;
    let meta = file.metadata().map_err(|_| TokenError::Io)?;
    if !meta.is_file() {
        return Err(TokenError::NotRegularFile);
    }
    check_mode(&meta)?;
    if meta.len() > MAX_TOKEN_FILE_BYTES {
        return Err(TokenError::TooLarge);
    }
    // One fixed buffer, one byte more than allowed: no reallocation leaves
    // a copy behind, and a file that grew after the check is still caught.
    let max = MAX_TOKEN_FILE_BYTES as usize;
    let mut buf = Zeroizing::new(vec![0u8; max + 1]);
    let mut n = 0;
    while n < buf.len() {
        match file.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return Err(TokenError::Io),
        }
    }
    if n > max {
        return Err(TokenError::TooLarge);
    }
    let text = std::str::from_utf8(&buf[..n]).map_err(|_| TokenError::BadFormat)?;
    Token::parse(text)
}

#[cfg(unix)]
fn check_mode(meta: &std::fs::Metadata) -> Result<(), TokenError> {
    use std::os::unix::fs::PermissionsExt;
    if meta.permissions().mode() & 0o077 != 0 {
        return Err(TokenError::PermissionsTooOpen);
    }
    Ok(())
}

/// The plugin runs on Linux only (cloud OBS); elsewhere there is no
/// permission check, so the file source refuses rather than trusting it.
#[cfg(not(unix))]
fn check_mode(_meta: &std::fs::Metadata) -> Result<(), TokenError> {
    Err(TokenError::PermissionsTooOpen)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "swlp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO-_";

    #[test]
    fn parses_the_token_format() {
        assert_eq!(TOKEN.len(), 48);
        assert_eq!(Token::parse(TOKEN).unwrap().as_str(), TOKEN);
        assert_eq!(Token::parse(&format!("{TOKEN}\n")).unwrap().as_str(), TOKEN);
        assert_eq!(
            Token::parse(&format!("{TOKEN} \r\n\t")).unwrap().as_str(),
            TOKEN
        );
        for bad in [
            String::new(),
            format!(" {TOKEN}"),
            TOKEN[..47].to_owned(),
            format!("{TOKEN}A"),
            TOKEN.replace("swlp_", "swlx_"),
            TOKEN.replace("swlp_", "SWLP_"),
            TOKEN.replace('a', "+"),
            TOKEN.replace('a', "\n"),
            TOKEN.replace('a', "\0"),
            TOKEN.replace('a', "é"),
            TOKEN.replace('-', "="),
        ] {
            assert_eq!(
                Token::parse(&bad).err(),
                Some(TokenError::BadFormat),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn debug_redacts() {
        let t = Token::parse(TOKEN).unwrap();
        assert_eq!(format!("{t:?}"), "Token(<redacted>)");
    }
}
