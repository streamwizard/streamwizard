use super::*;

// ---------------------------------------------------------------------------
// Errors

/// What kind of failure an [`Error`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// A send, receive or accept timeout passed (`SRT_ETIMEOUT`), or a
    /// non-blocking call had nothing to do.
    Timeout,
    /// The connection is gone: lost, not connected, closed or an invalid
    /// socket.
    Disconnected,
    /// The peer rejected the connection; see [`Error::reject_reason`].
    Rejected,
    /// No answer to the connection request (`SRT_ENOSERVER`).
    NoServer,
    /// Invalid argument (also raised by this crate, e.g. a too long
    /// stream id).
    InvalidArgument,
    Other,
}

/// A libsrt error: the operation, libsrt's error code and its message.
/// Messages come from libsrt and never contain stream ids or payload.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{op}: {message} (SRT error {code})")]
pub struct Error {
    pub(super) op: &'static str,
    pub(super) code: i32,
    pub(super) reject: Option<i32>,
    pub(super) message: String,
}

impl Error {
    /// The libsrt error of the last failed call on this thread.
    pub(super) fn last(op: &'static str) -> Self {
        let mut errno: c_int = 0;
        // SAFETY: errno_loc points to a live c_int.
        let code = unsafe { sys::srt_getlasterror(&mut errno) };
        let message = cstr_lossy(sys::srt_getlasterror_str());
        sys::srt_clearlasterror();
        Self {
            op,
            code,
            reject: None,
            message,
        }
    }

    pub(super) fn invalid(op: &'static str, message: &str) -> Self {
        Self {
            op,
            code: sys::SRT_EINVPARAM,
            reject: None,
            message: message.to_owned(),
        }
    }

    pub fn op(&self) -> &'static str {
        self.op
    }

    /// libsrt's `SRT_ERRNO` value.
    pub fn code(&self) -> i32 {
        self.code
    }

    /// For [`ErrorKind::Rejected`]: libsrt's reject reason (below 1000) or
    /// the listener's application code (1000 and up, e.g.
    /// [`RejectCode::NOT_FOUND`]).
    pub fn reject_reason(&self) -> Option<i32> {
        self.reject
    }

    pub fn kind(&self) -> ErrorKind {
        match self.code {
            sys::SRT_ETIMEOUT | sys::SRT_EASYNCRCV | sys::SRT_EASYNCSND => ErrorKind::Timeout,
            sys::SRT_ECONNLOST | sys::SRT_ENOCONN | sys::SRT_EINVSOCK | sys::SRT_ESCLOSED => {
                ErrorKind::Disconnected
            }
            sys::SRT_ECONNREJ => ErrorKind::Rejected,
            sys::SRT_ENOSERVER => ErrorKind::NoServer,
            sys::SRT_EINVPARAM => ErrorKind::InvalidArgument,
            _ => ErrorKind::Other,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn cstr_lossy(p: *const c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    // SAFETY: libsrt returns NUL-terminated strings that stay valid until
    // the next call on this thread; we copy right away.
    unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned()
}

/// libsrt's text for a reject reason.
pub fn reject_reason_str(reason: i32) -> String {
    if reason >= sys::SRT_REJC_PREDEFINED {
        return format!("application code {reason}");
    }
    cstr_lossy(sys::srt_rejectreason_str(reason))
}
