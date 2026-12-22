use super::*;

const ILLEGAL_ARGUMENT: &str = "java/lang/IllegalArgumentException";
const ILLEGAL_STATE: &str = "java/lang/IllegalStateException";

// ---------------------------------------------------------------------------
// Export plumbing

pub(super) enum Fail {
    /// Throw `class` with `message`.
    Throw(&'static str, String),
    /// A JNI call failed; usually a Java exception is already pending.
    Jni(jni::errors::Error),
}

impl From<jni::errors::Error> for Fail {
    fn from(e: jni::errors::Error) -> Self {
        Fail::Jni(e)
    }
}

/// Runs an export body: no panic leaves, errors become exceptions, and the
/// export returns `default` after an error.
pub(super) fn guard<'l, T>(
    env: &mut JNIEnv<'l>,
    default: T,
    body: impl FnOnce(&mut JNIEnv<'l>) -> Result<T, Fail>,
) -> T {
    let result = catch_unwind(AssertUnwindSafe(|| body(env)));
    let (class, message) = match result {
        Ok(Ok(v)) => return v,
        Ok(Err(Fail::Throw(class, message))) => (class, message),
        Ok(Err(Fail::Jni(e))) => (ILLEGAL_STATE, format!("JNI error: {e}")),
        Err(_) => (
            ILLEGAL_STATE,
            "internal error in the native sender".to_owned(),
        ),
    };
    if !env.exception_check().unwrap_or(true) {
        let _ = env.throw_new(class, message);
    }
    default
}

pub(super) fn illegal_argument(msg: impl Into<String>) -> Fail {
    Fail::Throw(ILLEGAL_ARGUMENT, msg.into())
}

pub(super) fn illegal_state(msg: impl Into<String>) -> Fail {
    Fail::Throw(ILLEGAL_STATE, msg.into())
}

/// Copies the secret out of the Java array into zeroizing memory and
/// zero-fills the array in place, whatever its length.
pub(super) fn take_secret(
    env: &mut JNIEnv<'_>,
    secret: &JByteArray<'_>,
) -> Result<Zeroizing<[u8; SESSION_SECRET_LEN]>, Fail> {
    if secret.is_null() {
        return Err(illegal_state("session secret is null"));
    }
    let len = usize::try_from(env.get_array_length(secret)?).unwrap_or(0);
    let mut raw = Zeroizing::new([0i8; SESSION_SECRET_LEN]);
    if len == SESSION_SECRET_LEN {
        env.get_byte_array_region(secret, 0, &mut raw[..])?;
    }
    let zeros = vec![0i8; len];
    env.set_byte_array_region(secret, 0, &zeros)?;
    if len != SESSION_SECRET_LEN {
        return Err(illegal_state(CreateError::SecretLength(len).to_string()));
    }
    let mut key = Zeroizing::new([0u8; SESSION_SECRET_LEN]);
    for (k, r) in key.iter_mut().zip(raw.iter()) {
        *k = *r as u8;
    }
    Ok(key)
}

pub(super) fn get_string(
    env: &mut JNIEnv<'_>,
    s: &JString<'_>,
    what: &str,
) -> Result<String, Fail> {
    if s.is_null() {
        return Err(illegal_state(format!("{what} is null")));
    }
    Ok(env.get_string(s)?.into())
}
