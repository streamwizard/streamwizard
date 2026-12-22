use super::*;

// ---------------------------------------------------------------------------
// Plain logic (host-tested, no JVM)

/// Kotlin `FrameType.wireValue` → protocol frame type. The values are the
/// wire values of §4.4 on both sides (KEY 1, DELTA 2, CONFIG 3, AUDIO 4,
/// AUDIO_CONFIG 5).
pub fn frame_type(value: jint) -> Option<FrameType> {
    u8::try_from(value)
        .ok()
        .and_then(|v| FrameType::try_from(v).ok())
}

/// Why `nativeCreate` failed. Messages carry no secret.
#[derive(Debug, PartialEq, Eq)]
pub enum CreateError {
    SessionId,
    SecretLength(usize),
    Port(jint),
    Latency(jint),
    /// start, min, max (kbit/s).
    Bitrate(jint, jint, jint),
    Resolve,
    Start(String),
}

impl std::fmt::Display for CreateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CreateError::SessionId => {
                write!(
                    f,
                    "session id must be 16 lowercase hex characters, not all zero"
                )
            }
            CreateError::SecretLength(n) => {
                write!(
                    f,
                    "session secret must be {SESSION_SECRET_LEN} bytes, got {n}"
                )
            }
            CreateError::Port(p) => write!(f, "port {p} is outside 1..=65535"),
            CreateError::Latency(ms) => write!(f, "latency {ms} ms is outside 800..=10000"),
            CreateError::Bitrate(start, min, max) => write!(
                f,
                "bitrate start {start}, min {min}, max {max} kbit/s: need 0 < min <= start <= max <= {MAX_BITRATE_KBPS}"
            ),
            CreateError::Resolve => write!(f, "cannot resolve the ingest host"),
            CreateError::Start(e) => write!(f, "cannot start the sender: {e}"),
        }
    }
}

/// Highest bitrate `nativeCreate` accepts, kbit/s (a sanity bound).
pub const MAX_BITRATE_KBPS: jint = 1_000_000;

/// Validated `nativeCreate` arguments, except the secret and callbacks.
#[derive(Debug, Clone, PartialEq)]
pub struct CreateArgs {
    pub session_id: u64,
    pub remote: SocketAddr,
    pub reliability: ReliabilityConfig,
    pub bitrate: BitrateLimits,
}

/// The sender's bitrate limits from `nativeCreate`, kbit/s:
/// `0 < min <= start <= max <= MAX_BITRATE_KBPS`.
pub fn parse_bitrate(start: jint, min: jint, max: jint) -> Result<BitrateLimits, CreateError> {
    let ok = 0 < min && min <= start && start <= max && max <= MAX_BITRATE_KBPS;
    if !ok {
        return Err(CreateError::Bitrate(start, min, max));
    }
    // In range, so all three are positive and fit a u32.
    Ok(BitrateLimits {
        start_kbps: start as u32,
        min_kbps: min as u32,
        max_kbps: max as u32,
    })
}

/// Validates the arguments and resolves `host` (blocking DNS for a name;
/// call `nativeCreate` off the main thread). IPv4 is preferred when a name
/// has both.
pub fn parse_create(
    session_id_hex: &str,
    host: &str,
    port: jint,
    latency_ms: jint,
    bitrate: (jint, jint, jint),
) -> Result<CreateArgs, CreateError> {
    let session_id = sender::parse_session_id(session_id_hex).ok_or(CreateError::SessionId)?;
    let port = u16::try_from(port)
        .ok()
        .filter(|&p| p != 0)
        .ok_or(CreateError::Port(port))?;
    let reliability = u64::try_from(latency_ms)
        .ok()
        .map(|ms| ReliabilityConfig::with_latency(ms * 1000))
        .filter(|c| c.validate().is_ok())
        .ok_or(CreateError::Latency(latency_ms))?;
    let bitrate = parse_bitrate(bitrate.0, bitrate.1, bitrate.2)?;
    let addrs: Vec<SocketAddr> = (host, port)
        .to_socket_addrs()
        .map_err(|_| CreateError::Resolve)?
        .collect();
    let remote = addrs
        .iter()
        .find(|a| a.is_ipv4())
        .or_else(|| addrs.first())
        .copied()
        .ok_or(CreateError::Resolve)?;
    Ok(CreateArgs {
        session_id,
        remote,
        reliability,
        bitrate,
    })
}

/// The power test switches of `nativeCreateLinked` (SWIRL-476): probe
/// interval in ms, audio copies, wake quantum in µs, silent standby
/// (SWIRL-477). Out-of-range values are clamped
/// ([`PowerConfig::clamped`]); the `bool` says whether any was.
pub fn parse_power(
    link_probe_interval_ms: jint,
    audio_copies: bool,
    wake_quantum_us: jint,
    standby_silent: bool,
) -> (PowerConfig, bool) {
    let asked = PowerConfig {
        // Negative becomes 0, clamped up to the minimum.
        link_probe_interval_us: u64::try_from(link_probe_interval_ms).unwrap_or(0) * 1000,
        audio_copies,
        wake_quantum_us: u64::try_from(wake_quantum_us).unwrap_or(0),
        standby_silent,
    };
    let power = asked.clamped();
    // A negative quantum clamps to 0 but would not show in `asked`.
    let clamped = power != asked || wake_quantum_us < 0;
    (power, clamped)
}

/// Checks `offset`/`length` against a direct buffer of `capacity` bytes.
pub fn buffer_range(capacity: usize, offset: jint, length: jint) -> Option<(usize, usize)> {
    let offset = usize::try_from(offset).ok()?;
    let length = usize::try_from(length).ok()?;
    (offset.checked_add(length)? <= capacity).then_some((offset, length))
}
