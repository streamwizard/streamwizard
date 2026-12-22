//! Property tests: no amplification, caps hold, from many sources.

use super::*;
use proptest::prelude::*;

/// 24 sources: IPv4 hosts and IPv6 addresses over three /56 prefixes.
fn source(i: u8, port: u16) -> SocketAddr {
    if i < 12 {
        addr(i, port)
    } else {
        let net = u16::from(i % 3) << 8;
        SocketAddr::from(([0x2001, 0xdb8, 0, net, 0, 0, 0, u16::from(i)], port))
    }
}

#[derive(Debug, Clone)]
enum Step {
    Bytes(Vec<u8>),
    Reg1(u8),
    /// REG2 with the n-th full id REG1 handed out so far.
    Reg2Known(usize),
    Reg2Unknown(u8),
    Keepalive(usize),
    Data(u32),
    Poll,
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        proptest::collection::vec(any::<u8>(), 0..300).prop_map(Step::Bytes),
        any::<u8>().prop_map(Step::Reg1),
        any::<usize>().prop_map(Step::Reg2Known),
        any::<u8>().prop_map(Step::Reg2Unknown),
        (2usize..120).prop_map(Step::Keepalive),
        any::<u32>().prop_map(Step::Data),
        Just(Step::Poll),
    ]
}

proptest! {
    /// Any mix of valid and invalid registrations and packets from 24
    /// sources: no panic, no answer longer than the request, no answer to
    /// an address that is not a link unless it sent a valid REG1 or REG2,
    /// and every cap holds.
    #[test]
    fn never_amplifies(
        steps in proptest::collection::vec((0u8..24, 1u16..4, step(), 0u64..700), 1..120)
    ) {
        let c = Config::default();
        let mut r = reg();
        let mut ids: Vec<GroupId> = Vec::new();
        let mut now = 0;
        for (src, port, step, dt) in steps {
            now += dt;
            let bytes = match step {
                Step::Bytes(b) => b,
                Step::Reg1(b) => reg1(&sender_id(b)),
                Step::Reg2Known(n) if !ids.is_empty() => reg2(&ids[n % ids.len()]),
                Step::Reg2Known(_) => reg2(&sender_id(0xEE)),
                Step::Reg2Unknown(b) => reg2(&sender_id(b)),
                Step::Keepalive(len) => {
                    let mut k = vec![0x90, 0x00];
                    k.resize(len, 7);
                    k
                }
                Step::Data(seq) => data(seq & 0x7FFF_FFFF),
                Step::Poll => {
                    r.poll(t(now));
                    continue;
                }
            };
            let from = source(src, port);
            let was_link = r.link_of(from).is_some();
            let is_reg = matches!(Message::parse(&bytes), Some(Message::Reg1(_) | Message::Reg2(_)));
            let is_reg1 = matches!(Message::parse(&bytes), Some(Message::Reg1(_)));
            let groups = r.group_count();
            if let Outcome::Reply { reply, .. } = r.on_datagram(t(now), from, &bytes) {
                prop_assert!(reply.as_bytes().len() <= bytes.len());
                prop_assert!(was_link || is_reg);
                if let Some(Message::Reg2(full)) = Message::parse(reply.as_bytes())
                    && is_reg1
                {
                    ids.push(full);
                }
            }
            // REG1 keeps no state.
            prop_assert!(!is_reg1 || r.group_count() == groups);
            prop_assert!(r.group_count() <= c.max_groups);
            let pending = r.groups.values().filter(|g| !g.authorized).count();
            prop_assert!(pending <= c.max_pending_groups);
            for g in r.groups.values() {
                prop_assert!(g.links.len() <= c.max_links);
                prop_assert!(g.links.windows(2).all(|w| w[0].last_seen >= w[1].last_seen));
            }
        }
    }
}
