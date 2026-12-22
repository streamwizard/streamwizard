use super::*;

/// `errno` EPERM (the same on every Linux / Android ABI).
const EPERM: i32 = 1;

/// [`Sender::add_link`] with a socket setup bound to `net` by `bind`, as
/// an `nativeAddLink` result code. A failed setup fails this link only
/// (the sender's other links are not touched; `Sender::add_link` opens
/// the socket before it hands the link to the sender thread).
pub(super) fn add_link(
    entry: &SenderEntry,
    id: u8,
    kind: LinkKind,
    net: u64,
    remote: Option<SocketAddr>,
    bind: links::BindFn,
) -> jint {
    if entry.sender.link_ids().contains(&id) {
        // Before link_config: the existing link keeps its binding.
        return links::ADD_EXISTS;
    }
    let config = links::link_config(&entry.nets, id, kind, net, remote, bind);
    match entry.sender.add_link(config) {
        Ok(_) => links::ADD_OK,
        Err(AddLinkError::Exists(_)) => links::ADD_EXISTS,
        Err(e) => {
            entry.nets.remove(id);
            match e {
                AddLinkError::TooMany => links::ADD_TOO_MANY,
                AddLinkError::Socket(err) => {
                    log::warn(&format!("link {id}: socket setup failed: {err}"));
                    // EPERM (1) from android_setsocknetwork: a non-bypassable VPN.
                    // Not ErrorKind::PermissionDenied: that also covers EACCES.
                    if err.raw_os_error() == Some(EPERM) {
                        links::ADD_VPN_BLOCKED
                    } else {
                        links::ADD_SOCKET
                    }
                }
                AddLinkError::Spawn(_) => links::ADD_SPAWN,
                AddLinkError::Exists(_) | AddLinkError::Stopped => links::ADD_STOPPED,
            }
        }
    }
}

pub(super) fn remove_link(entry: &SenderEntry, id: u8) -> bool {
    if !entry.sender.remove_link(id) {
        return false;
    }
    entry.nets.remove(id);
    true
}

pub(super) fn rebind_link(entry: &SenderEntry, id: u8, net: u64) -> bool {
    if !entry.sender.link_ids().contains(&id) || !entry.nets.set(id, net) {
        return false;
    }
    entry.sender.rebind_link(id);
    true
}

/// The contents of a Kotlin `IntArray` of at most 256 values; `None` for a
/// null or longer array.
pub(super) fn int_array(
    env: &mut JNIEnv<'_>,
    array: &JIntArray<'_>,
) -> Result<Option<Vec<jint>>, Fail> {
    if array.is_null() {
        return Ok(None);
    }
    let len = usize::try_from(env.get_array_length(array)?).unwrap_or(usize::MAX);
    if len > 256 {
        return Ok(None);
    }
    let mut out = vec![0; len];
    env.get_int_array_region(array, 0, &mut out)?;
    Ok(Some(out))
}

pub(super) fn set_link_shares(entry: &SenderEntry, shares: &[(u8, u8)]) -> bool {
    entry.sender.set_link_shares(shares)
}
