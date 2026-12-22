//! Per-session packet trace for debugging (architecture §5.3).
//!
//! One JSON object per line in `<trace_dir>/<session_id>-<start>.jsonl`:
//!
//! ```json
//! {"ts_us":1763650000123456,"dir":"in","link_id":0,"addr":"192.0.2.7:50123",
//!  "type":"DATA","tx_counter":42,"seq":17,"size":1200,"verdict":"ok"}
//! ```
//!
//! Only clear-header fields, the media header of authentic `DATA` packets
//! (`seq`, and since SWIRL-194 `frame_type`, `capture_ts`, `frame_seq`,
//! `frag_index`, `frag_count`), sizes and verdicts are written; never
//! payload bytes, the session secret or keys. For rejected packets the
//! header fields are as received (unauthenticated).
//!
//! Frame lines (SWIRL-194, the frame timing join `scripts/trace/join-frames.py`)
//! have an `ev` instead of a `dir`; `now_us`, `release_us` and `stamp_us`
//! are on the session clock (µs since the session task started):
//!
//! ```json
//! {"ts_us":…,"ev":"release","feed":0,"frame_type":"audio","capture_ts":81239990,"frame_seq":17,"size":372,"now_us":912000,"release_us":912010}
//! {"ts_us":…,"ev":"plugin_stamp","frame_type":"audio","capture_ts":81239990,"pts":81218657,"stamp_us":890677,"fill":true,"size":6}
//! {"ts_us":…,"ev":"lost","feed":0,"first_frame_seq":18,"count":1,"frame_type":null}
//! {"ts_us":…,"ev":"late","feed":0,"frame_seq":19,"frame_type":"video_delta"}
//! ```
//!
//! `release`: a frame the receiver released to the outputs, at `now_us`,
//! scheduled for `release_us` (`null` before the playout clock runs).
//! `plugin_stamp`: an audio frame as the phone session's plugin feed stamps
//! it (§5.3 "audio stamps"): `stamp_us` is the plugin's timestamp, `pts`
//! the `capture_ts` the plugin rebuilds through `CLOCK_MAP`, `capture_ts`
//! the original of the real frame it came with; `fill` marks a silent frame
//! put into a hole. `lost`/`late`: the receiver gave frames up.
//!
//! The last line is `{"ts_us":…,"stats":{…}}` with the
//! session counters. A trace stops at `max_bytes` (one final
//! `"truncated":true` line) so a flood can't fill the disk.

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use protocol::{FrameType, MediaHeader, PacketType};
use serde::Serialize;
use time::OffsetDateTime;
use tracing::warn;

use crate::output::compact_utc;
use crate::session::SessionId;

/// Direction of a traced datagram.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Dir {
    In,
    Out,
}

/// What happened to a datagram.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Opened (in) or sent (out).
    Ok,
    Replayed,
    TooOld,
    AuthFailed,
    Malformed,
    WrongSession,
    /// Authentic, but the body does not decode.
    DecodeError,
    /// Authentic, but not a type the phone sends (or not handled yet).
    Ignored,
    /// The session's queue was full; dropped before opening.
    QueueFull,
    SendFailed,
}

/// Wire name of a packet type, as in §4.4.
pub fn type_name(t: PacketType) -> &'static str {
    match t {
        PacketType::LinkHello => "LINK_HELLO",
        PacketType::Data => "DATA",
        PacketType::Ack => "ACK",
        PacketType::Nack => "NACK",
        PacketType::Probe => "PROBE",
        PacketType::Feedback => "FEEDBACK",
        PacketType::Metadata => "METADATA",
        PacketType::Control => "CONTROL",
        PacketType::ReturnData => "RETURN_DATA",
        PacketType::FecRepair => "FEC_REPAIR",
    }
}

/// Name of a frame type in the frame lines and media fields (the same as
/// the sender's frame trace, `sender::frame_trace`).
pub fn frame_type_name(t: FrameType) -> &'static str {
    match t {
        FrameType::VideoKey => "video_key",
        FrameType::VideoDelta => "video_delta",
        FrameType::VideoConfig => "video_config",
        FrameType::Audio => "audio",
        FrameType::AudioConfig => "audio_config",
    }
}

/// The media header fields of an authentic `DATA` packet (SWIRL-194).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MediaFields {
    pub frame_type: &'static str,
    pub capture_ts: u64,
    pub frame_seq: u32,
    pub frag_index: u16,
    pub frag_count: u16,
}

impl From<&MediaHeader> for MediaFields {
    fn from(h: &MediaHeader) -> Self {
        Self {
            frame_type: frame_type_name(h.frame_type),
            capture_ts: h.capture_ts,
            frame_seq: h.frame_seq,
            frag_index: h.frag_index,
            frag_count: h.frag_count,
        }
    }
}

/// One traced datagram.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Record {
    pub dir: Dir,
    pub link_id: u8,
    /// Source (in) or destination (out).
    pub addr: SocketAddr,
    #[serde(rename = "type")]
    pub packet_type: &'static str,
    pub tx_counter: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seq: Option<u32>,
    /// Datagram size in bytes.
    pub size: usize,
    pub verdict: Verdict,
    /// Authentic `DATA` only (`None` writes no fields).
    #[serde(flatten)]
    pub media: Option<MediaFields>,
}

/// One frame line (module docs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "ev", rename_all = "snake_case")]
pub enum FrameEvent {
    Release {
        feed: u8,
        frame_type: &'static str,
        capture_ts: u64,
        frame_seq: u32,
        size: usize,
        now_us: u64,
        release_us: Option<u64>,
    },
    PluginStamp {
        frame_type: &'static str,
        capture_ts: u64,
        pts: u64,
        stamp_us: u64,
        fill: bool,
        size: usize,
    },
    Lost {
        feed: u8,
        first_frame_seq: u32,
        count: u32,
        frame_type: Option<&'static str>,
    },
    Late {
        feed: u8,
        frame_seq: u32,
        frame_type: &'static str,
    },
}

#[derive(Serialize)]
struct Line<'a, T: Serialize> {
    ts_us: u64,
    #[serde(flatten)]
    record: &'a T,
}

fn wall_us() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_micros() as u64)
}

/// The trace file of one session.
#[derive(Debug)]
pub struct PacketTrace {
    path: PathBuf,
    out: Option<BufWriter<File>>,
    written: u64,
    max_bytes: u64,
    truncated: bool,
}

impl PacketTrace {
    /// Creates `<dir>/<session_id>-<started>.jsonl` (with a numeric suffix
    /// if it exists).
    pub fn create(
        dir: &Path,
        session: SessionId,
        started: OffsetDateTime,
        max_bytes: u64,
    ) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let base = format!("{session}-{}", compact_utc(started));
        let mut n = 0u32;
        loop {
            let name = if n == 0 {
                format!("{base}.jsonl")
            } else {
                format!("{base}-{n}.jsonl")
            };
            let path = dir.join(name);
            match File::create_new(&path) {
                Ok(f) => {
                    return Ok(Self {
                        path,
                        out: Some(BufWriter::new(f)),
                        written: 0,
                        max_bytes,
                        truncated: false,
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
                Err(e) => return Err(e),
            }
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn write_line(&mut self, line: &[u8], force: bool) {
        if self.truncated && !force {
            return;
        }
        let Some(out) = self.out.as_mut() else {
            return;
        };
        let result = if !force && self.written + line.len() as u64 + 1 > self.max_bytes {
            self.truncated = true;
            warn!(path = %self.path.display(), "packet trace reached its size limit; trace stopped");
            writeln!(out, "{{\"ts_us\":{},\"truncated\":true}}", wall_us())
        } else {
            self.written += line.len() as u64 + 1;
            out.write_all(line).and_then(|()| out.write_all(b"\n"))
        };
        if let Err(e) = result {
            warn!(path = %self.path.display(), error = %e, "packet trace write failed; trace disabled");
            self.out = None;
        }
    }

    pub fn record(&mut self, record: &Record) {
        self.line(record);
    }

    /// A frame line (module docs).
    pub fn frame(&mut self, event: &FrameEvent) {
        self.line(event);
    }

    fn line<T: Serialize>(&mut self, record: &T) {
        if self.out.is_none() || self.truncated {
            return;
        }
        let line = Line {
            ts_us: wall_us(),
            record,
        };
        match serde_json::to_vec(&line) {
            Ok(bytes) => self.write_line(&bytes, false),
            Err(e) => warn!(error = %e, "packet trace record did not serialize"),
        }
    }

    /// Writes the final `stats` line (also after truncation).
    pub fn stats(&mut self, stats: &serde_json::Value) {
        let line = serde_json::json!({ "ts_us": wall_us(), "stats": stats });
        if let Ok(bytes) = serde_json::to_vec(&line) {
            self.write_line(&bytes, true);
        }
    }

    pub fn flush(&mut self) {
        if let Some(out) = self.out.as_mut()
            && let Err(e) = out.flush()
        {
            warn!(path = %self.path.display(), error = %e, "packet trace flush failed; trace disabled");
            self.out = None;
        }
    }
}

impl Drop for PacketTrace {
    fn drop(&mut self) {
        self.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line<T: Serialize>(t: &T) -> serde_json::Value {
        serde_json::to_value(Line {
            ts_us: 5,
            record: t,
        })
        .unwrap()
    }

    #[test]
    fn data_records_carry_the_media_header_and_others_do_not() {
        let mut r = Record {
            dir: Dir::In,
            link_id: 0,
            addr: "192.0.2.7:5000".parse().unwrap(),
            packet_type: "DATA",
            tx_counter: 9,
            seq: Some(3),
            size: 1200,
            verdict: Verdict::Ok,
            media: Some(MediaFields {
                frame_type: "audio",
                capture_ts: 77,
                frame_seq: 4,
                frag_index: 0,
                frag_count: 1,
            }),
        };
        let v = line(&r);
        assert_eq!(v["ts_us"], 5);
        assert_eq!(v["dir"], "in");
        assert_eq!(v["type"], "DATA");
        assert_eq!(v["seq"], 3);
        assert_eq!(
            (&v["frame_type"], &v["capture_ts"], &v["frame_seq"]),
            (&"audio".into(), &77.into(), &4.into())
        );
        assert_eq!((&v["frag_index"], &v["frag_count"]), (&0.into(), &1.into()));
        r.media = None;
        r.seq = None;
        let v = line(&r);
        let mut keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "addr",
                "dir",
                "link_id",
                "size",
                "ts_us",
                "tx_counter",
                "type",
                "verdict"
            ]
        );
    }

    #[test]
    fn frame_lines_are_tagged_by_ev() {
        let v = line(&FrameEvent::Release {
            feed: 0,
            frame_type: "video_key",
            capture_ts: 10,
            frame_seq: 2,
            size: 5000,
            now_us: 100,
            release_us: None,
        });
        assert_eq!(v["ev"], "release");
        assert!(v["release_us"].is_null());
        assert!(
            v.get("dir").is_none(),
            "summarize.py tells them apart by dir"
        );
        let v = line(&FrameEvent::PluginStamp {
            frame_type: "audio",
            capture_ts: 10,
            pts: 9,
            stamp_us: 50,
            fill: true,
            size: 6,
        });
        assert_eq!(
            (&v["ev"], &v["fill"]),
            (&"plugin_stamp".into(), &true.into())
        );
        let v = line(&FrameEvent::Lost {
            feed: 0,
            first_frame_seq: 3,
            count: 2,
            frame_type: None,
        });
        assert_eq!((&v["ev"], &v["count"]), (&"lost".into(), &2.into()));
    }
}
