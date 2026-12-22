//! `nativeSetPrivacy` (SWIRL-441): the privacy button's backup over SWL.

use protocol::PrivacyCmd;

use super::*;

/// `nativeSetPrivacy(handle: Long, sceneUuid: String?): Boolean`: the
/// privacy scene's OBS uuid to the ingest (`Sender::set_privacy`); null =
/// privacy off. Never blocks. False (nothing sent) for a string that is not
/// a uuid (8-4-4-4-12 hex, any case), an unknown handle or a stopped sender.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_streamwizard_irl_net_NativeSender_nativeSetPrivacy<'l>(
    mut env: JNIEnv<'l>,
    _class: JClass<'l>,
    handle: jlong,
    scene_uuid: JString<'l>,
) -> jboolean {
    guard(&mut env, JNI_FALSE, |env| {
        let scene = if scene_uuid.is_null() {
            None
        } else {
            let s: String = env.get_string(&scene_uuid)?.into();
            match PrivacyCmd::parse_scene(&s) {
                Some(u) => Some(u),
                None => return Ok(JNI_FALSE),
            }
        };
        Ok(match SENDERS.get(handle) {
            Some(entry) if entry.sender.set_privacy(scene) => JNI_TRUE,
            _ => JNI_FALSE,
        })
    })
}
