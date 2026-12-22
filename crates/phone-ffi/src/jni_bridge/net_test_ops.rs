//! `nativeSetNetTest` (SWIRL-493): the live view's debug "bad connection"
//! test. Kotlin declares it only in debug builds (`NetTestNative` in
//! `src/debug`); the one native library serves every variant, so the symbol
//! stays here, but a release build has nothing that calls it.

use std::num::NonZeroU32;

use sender::NetTest;

use super::*;

/// The Kotlin value: 0 normal, -1 no signal, > 0 a rate in kbit/s; `None`
/// for anything else.
pub(super) fn parse_net_test(value: jint) -> Option<Option<NetTest>> {
    match value {
        0 => Some(None),
        -1 => Some(Some(NetTest::NoSignal)),
        v => NonZeroU32::new(u32::try_from(v).ok()?).map(|k| Some(NetTest::Rate(k))),
    }
}

/// `nativeSetNetTest(handle: Long, value: Int): Boolean`
/// (`Sender::set_net_test`). Never blocks. False for a value that is not
/// one, an unknown handle or a stopped sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NetTestNative_nativeSetNetTest<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    value: jint,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |_| {
        let Some(test) = parse_net_test(value) else {
            return Ok(JNI_FALSE);
        };
        Ok(match SENDERS.get(handle) {
            Some(entry) if entry.sender.set_net_test(test) => JNI_TRUE,
            _ => JNI_FALSE,
        })
    })
}
