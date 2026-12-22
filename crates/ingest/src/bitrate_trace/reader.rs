use super::*;

// ----- reader -----

/// A bitrate trace as read back.
#[derive(Debug, Clone)]
pub struct TraceFile {
    pub header: Header,
    /// Every line after the first, in order.
    pub events: Vec<Event>,
    /// Lines that did not parse (a file copied while it was written ends in
    /// a partial line).
    pub bad_lines: usize,
}

impl TraceFile {
    /// Events dropped on a full queue (from the `end` line; `None` without
    /// one, e.g. a file copied while the session ran).
    pub fn dropped(&self) -> Option<u64> {
        self.events.iter().rev().find_map(|e| match e {
            Event::End { dropped, .. } => Some(*dropped),
            _ => None,
        })
    }

    pub fn truncated(&self) -> bool {
        self.events
            .iter()
            .any(|e| matches!(e, Event::Truncated { .. }))
    }
}

/// Why a trace could not be read.
#[derive(Debug, thiserror::Error)]
pub enum ReadError {
    #[error("read failed: {0}")]
    Io(#[from] io::Error),
    #[error("not a bitrate trace (first line: {0})")]
    NotATrace(String),
    #[error("bitrate trace version {0} is not supported (this tool reads {VERSION})")]
    Version(u32),
}

/// Parses a trace from its text.
pub fn parse(text: &str) -> Result<TraceFile, ReadError> {
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let first = lines.next().unwrap_or_default();
    let header = match serde_json::from_str::<Event>(first) {
        Ok(Event::Start(h)) if h.format == FORMAT => *h,
        Ok(_) => return Err(ReadError::NotATrace("not a start line".to_owned())),
        Err(e) => return Err(ReadError::NotATrace(e.to_string())),
    };
    if header.version != VERSION {
        return Err(ReadError::Version(header.version));
    }
    let mut events = Vec::new();
    let mut bad_lines = 0;
    for line in lines {
        match serde_json::from_str::<Event>(line) {
            Ok(ev) => events.push(ev),
            Err(_) => bad_lines += 1,
        }
    }
    Ok(TraceFile {
        header,
        events,
        bad_lines,
    })
}

/// Reads a trace file.
pub fn read(path: &Path) -> Result<TraceFile, ReadError> {
    parse(&fs::read_to_string(path)?)
}
