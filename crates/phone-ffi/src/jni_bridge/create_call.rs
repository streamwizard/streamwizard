use super::*;

/// The first link of a new sender, as Kotlin passed it.
pub(super) struct FirstLink {
    pub(super) id: jint,
    pub(super) kind: jint,
    pub(super) net: jlong,
}

/// The arguments of both create exports.
pub(super) struct CreateCall<'l> {
    pub(super) session_id_hex: JString<'l>,
    pub(super) secret: JByteArray<'l>,
    pub(super) host: JString<'l>,
    pub(super) port: jint,
    pub(super) latency_ms: jint,
    pub(super) bitrate: (jint, jint, jint),
    pub(super) first: FirstLink,
    /// [`parse_power`]'s result: the switches and whether any was clamped.
    pub(super) power: (PowerConfig, bool),
    pub(super) callbacks: JObject<'l>,
}

pub(super) fn create<'l>(env: &mut JNIEnv<'l>, c: CreateCall<'l>) -> jlong {
    guard(env, 0, |env| {
        // First, so the array is wiped whatever else is wrong.
        let key = take_secret(env, &c.secret)?;
        let session_id_hex = get_string(env, &c.session_id_hex, "session id")?;
        let host = get_string(env, &c.host, "host")?;
        if c.callbacks.is_null() {
            return Err(illegal_state("callbacks is null"));
        }
        let link_id = links::link_id(c.first.id).map_err(|e| illegal_state(e.to_string()))?;
        let link_kind = links::link_kind(c.first.kind).map_err(|e| illegal_state(e.to_string()))?;
        let args = parse_create(&session_id_hex, &host, c.port, c.latency_ms, c.bitrate)
            .map_err(|e| illegal_state(e.to_string()))?;
        let callbacks = JniCallbacks::new(env, &c.callbacks)?;
        let nets = LinkNets::default();
        let binding = nets.insert(link_id, links::net_handle(c.first.net));
        let mut config = SenderConfig::new(args.session_id, key, args.remote);
        config.reliability = args.reliability;
        config.start_bitrate_kbps = args.bitrate.start_kbps;
        config.min_bitrate_kbps = args.bitrate.min_kbps;
        config.max_bitrate_kbps = args.bitrate.max_kbps;
        config.frame_trace = frame_trace_for_new_sender();
        config.link_id = link_id;
        config.link_kind = link_kind;
        let (power, clamped) = c.power;
        if clamped {
            log::warn(&format!("power test switches clamped to {power:?}"));
        }
        config.power = power;
        // A first link that cannot bind to its network starts unbound
        // (one warning) instead of failing the start.
        config.socket_setup = Some(links::first_link_setup(
            binding,
            links::bind_to_network,
            log::warn,
        ));
        let sender = Sender::start(config, Box::new(callbacks))
            .map_err(|e| illegal_state(CreateError::Start(error_chain(&e)).to_string()))?;
        log_frame_trace(&sender);
        Ok(SENDERS.insert(Arc::new(SenderEntry { sender, nets })))
    })
}

fn error_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}
