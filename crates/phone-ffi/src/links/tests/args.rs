use super::*;

#[test]
fn link_ids_and_kinds_are_validated() {
    assert_eq!(link_id(0), Ok(0));
    assert_eq!(link_id(255), Ok(255));
    assert_eq!(link_id(256), Err(LinkArgError::LinkId(256)));
    assert_eq!(link_id(-1), Err(LinkArgError::LinkId(-1)));
    assert_eq!(link_kind(1), Ok(LinkKind::Wifi));
    assert_eq!(link_kind(2), Ok(LinkKind::Cellular));
    assert_eq!(link_kind(3), Ok(LinkKind::Ethernet));
    assert_eq!(link_kind(255), Ok(LinkKind::Other));
    assert_eq!(link_kind(0), Err(LinkArgError::Kind(0)));
    assert_eq!(link_kind(256 + 1), Err(LinkArgError::Kind(257)));
}

#[test]
fn link_shares_are_validated() {
    assert_eq!(link_shares(&[], &[]), Some(vec![]));
    assert_eq!(
        link_shares(&[0, 1, 2], &[90, 10, 0]),
        Some(vec![(0, 90), (1, 10), (2, 0)])
    );
    assert_eq!(link_shares(&[255], &[100]), Some(vec![(255, 100)]));
    // Lengths differ.
    assert_eq!(link_shares(&[0, 1], &[50]), None);
    assert_eq!(link_shares(&[], &[50]), None);
    // Out of range.
    assert_eq!(link_shares(&[0], &[101]), None);
    assert_eq!(link_shares(&[0], &[-1]), None);
    assert_eq!(link_shares(&[256], &[10]), None);
    assert_eq!(link_shares(&[-1], &[10]), None);
    // An id twice.
    assert_eq!(link_shares(&[1, 1], &[10, 20]), None);
}

#[test]
fn link_limits_are_validated() {
    use sender::WhenAlone::{KeepLimit, UseFully};
    assert_eq!(link_limits(&[], &[], 0), Some((vec![], UseFully)));
    assert_eq!(
        link_limits(&[0, 1, 2], &[100, 10, 0], 1),
        Some((vec![(0, 100), (1, 10), (2, 0)], KeepLimit))
    );
    assert_eq!(link_limits(&[0], &[50], 2), None, "unknown when-alone code");
    assert_eq!(link_limits(&[0], &[50], -1), None);
    assert_eq!(link_limits(&[0, 1], &[50], 0), None);
    assert_eq!(link_limits(&[0], &[101], 0), None);
    assert_eq!(link_limits(&[0], &[-1], 0), None);
    assert_eq!(link_limits(&[256], &[10], 0), None);
    assert_eq!(link_limits(&[1, 1], &[10, 20], 0), None);
}

#[test]
fn link_remote_is_optional_and_never_named_in_errors() {
    assert_eq!(link_remote(None, 0), Ok(None));
    assert_eq!(link_remote(Some(""), 0), Ok(None));
    assert_eq!(
        link_remote(Some("127.0.0.1"), 7100),
        Ok(Some("127.0.0.1:7100".parse().unwrap()))
    );
    assert_eq!(
        link_remote(Some("127.0.0.1"), 0),
        Err(LinkArgError::Port(0))
    );
    assert_eq!(
        link_remote(Some("127.0.0.1"), 70_000),
        Err(LinkArgError::Port(70_000))
    );
    let err = link_remote(Some("no-such-host.invalid"), 7100).unwrap_err();
    assert_eq!(err, LinkArgError::Resolve);
    assert!(!err.to_string().contains("invalid"), "{err}");
}

#[test]
fn net_handles_cast_like_the_ndk_says() {
    assert_eq!(net_handle(0), 0);
    assert_eq!(net_handle(432_902_426_637), 432_902_426_637);
    assert_eq!(net_handle(-1), u64::MAX);
}
