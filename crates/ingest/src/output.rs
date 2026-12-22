//! Per-session recording of released frames into playable raw files
//! (architecture §5.3).
//!
//! For each feed, in `<output_dir>/<session_id>-<start>/`:
//!
//! - `feed<N>.h264` or `feed<N>.hevc`: Annex B. The parameter sets from the
//!   latest `VIDEO_CONFIG` are written before the first keyframe and before
//!   the first keyframe after they change, unless that keyframe carries
//!   parameter sets in-band. Nothing is written before the first keyframe,
//!   and after a lost video frame delta frames are skipped until the next
//!   keyframe, so the file always decodes cleanly.
//! - `feed<N>.aac`: ADTS, one header per raw AAC access unit, built from
//!   the latest `AUDIO_CONFIG`. Audio before the first config is skipped.
//!   Missing audio frames (a capture-time hole of at least half a frame, up
//!   to 2 s) are replaced by silent AAC frames ([`crate::silence`]), so the
//!   file's duration follows the capture clock.
//!
//! The directory and files are created on the first write, so a session
//! that never delivers media leaves nothing behind. Files are buffered;
//! [`Recording::flush`] and [`Recording::finish`] write them out. A
//! session's recording runs on its own writer thread, with size caps
//! ([`crate::recorder`]).

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

use protocol::{Frame, FrameType};
use time::OffsetDateTime;
use tracing::{debug, info, warn};

use crate::media::{self, AudioSpecificConfig, VideoCodec};
use crate::session::SessionId;
use crate::silence::{GapFiller, Outcome};

const FILE_BUFFER: usize = 256 * 1024;

/// Counters of one recording.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RecordingStats {
    pub video_frames: u64,
    pub audio_frames: u64,
    pub config_frames: u64,
    /// Video frames not written: before the first keyframe or config, after
    /// a gap until the next keyframe, or not Annex B.
    pub video_skipped: u64,
    /// Audio frames not written: no usable config yet, or too large for ADTS.
    pub audio_skipped: u64,
    /// Silent frames written in place of missing audio frames.
    pub audio_silence_frames: u64,
    /// Audio holes left unfilled: longer than 2 s, or no silent frame for
    /// the config.
    pub audio_gaps_unfilled: u64,
    /// Config frames that could not be used (unknown codec, bad ASC).
    pub bad_config: u64,
    pub bytes: u64,
}

/// `YYYYMMDDTHHMMSSZ`, for directory and file names.
pub fn compact_utc(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// Recording of one session. See the module docs.
#[derive(Debug)]
pub struct Recording {
    root: PathBuf,
    name: String,
    dir: Option<PathBuf>,
    feeds: BTreeMap<u8, FeedOut>,
    stats: RecordingStats,
}

#[derive(Debug, Default)]
struct FeedOut {
    video: VideoOut,
    audio: AudioOut,
}

#[derive(Debug)]
struct VideoOut {
    codec: Option<VideoCodec>,
    params: Option<Vec<u8>>,
    params_written: bool,
    /// True until a keyframe is written, and again after a gap.
    need_keyframe: bool,
    file: Option<BufWriter<File>>,
    warned: bool,
}

impl Default for VideoOut {
    fn default() -> Self {
        Self {
            codec: None,
            params: None,
            params_written: false,
            need_keyframe: true,
            file: None,
            warned: false,
        }
    }
}

#[derive(Debug, Default)]
struct AudioOut {
    config: Option<AudioSpecificConfig>,
    file: Option<BufWriter<File>>,
    gaps: GapFiller,
    warned: bool,
}

impl Recording {
    /// A recording under `root` named `<session_id>-<started>`. Nothing is
    /// created until the first write.
    pub fn new(root: &Path, session: SessionId, started: OffsetDateTime) -> Self {
        Self {
            root: root.to_owned(),
            name: format!("{session}-{}", compact_utc(started)),
            dir: None,
            feeds: BTreeMap::new(),
            stats: RecordingStats::default(),
        }
    }

    /// The recording directory, once something was written.
    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref()
    }

    pub fn stats(&self) -> RecordingStats {
        self.stats
    }

    fn ensure_dir(&mut self) -> io::Result<PathBuf> {
        if let Some(d) = &self.dir {
            return Ok(d.clone());
        }
        fs::create_dir_all(&self.root)?;
        // A session looked up again after an idle timeout within the same
        // second gets a suffix instead of reusing the directory.
        for n in 0u32.. {
            let name = if n == 0 {
                self.name.clone()
            } else {
                format!("{}-{n}", self.name)
            };
            let dir = self.root.join(name);
            match fs::create_dir(&dir) {
                Ok(()) => {
                    info!(dir = %dir.display(), "recording started");
                    self.dir = Some(dir.clone());
                    return Ok(dir);
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists && n < 1000 => continue,
                Err(e) => return Err(e),
            }
        }
        unreachable!("the loop returns")
    }

    fn open(&mut self, file_name: String) -> io::Result<BufWriter<File>> {
        let dir = self.ensure_dir()?;
        let file = File::create(dir.join(file_name))?;
        Ok(BufWriter::with_capacity(FILE_BUFFER, file))
    }

    /// After a lost or late video frame: skip delta frames until the next
    /// keyframe.
    pub fn video_gap(&mut self, feed_id: u8) {
        if let Some(f) = self.feeds.get_mut(&feed_id) {
            f.video.need_keyframe = true;
        }
    }

    /// Writes one released frame.
    pub fn write_frame(&mut self, frame: &Frame) -> io::Result<()> {
        let feed_id = frame.feed_id;
        let data = frame.data.as_slice();
        match frame.frame_type {
            FrameType::VideoConfig => {
                self.stats.config_frames += 1;
                let feed = self.feeds.entry(feed_id).or_default();
                let Some(codec) = media::detect_codec(data) else {
                    self.stats.bad_config += 1;
                    if !feed.video.warned {
                        feed.video.warned = true;
                        warn!(
                            feed_id,
                            "video config is not Annex B H.264 or HEVC parameter sets"
                        );
                    }
                    return Ok(());
                };
                let v = &mut feed.video;
                match v.codec {
                    None => {
                        info!(feed_id, %codec, "video codec detected");
                        v.codec = Some(codec);
                    }
                    Some(c) if c != codec => {
                        self.stats.bad_config += 1;
                        if !v.warned {
                            v.warned = true;
                            warn!(feed_id, from = %c, to = %codec, "video codec change mid-session is not supported");
                        }
                        return Ok(());
                    }
                    Some(_) => {}
                }
                if v.params.as_deref() != Some(data) {
                    v.params = Some(data.to_vec());
                    v.params_written = false;
                }
                Ok(())
            }
            FrameType::VideoKey | FrameType::VideoDelta => self.write_video(frame),
            FrameType::AudioConfig => {
                self.stats.config_frames += 1;
                let feed = self.feeds.entry(feed_id).or_default();
                match AudioSpecificConfig::parse(data) {
                    Some(asc) => {
                        if feed.audio.config.is_none() {
                            info!(
                                feed_id,
                                object_type = asc.object_type,
                                sample_rate = asc.sample_rate(),
                                channels = asc.channel_config,
                                "audio config"
                            );
                        }
                        feed.audio.config = Some(asc);
                    }
                    None => {
                        self.stats.bad_config += 1;
                        if !feed.audio.warned {
                            feed.audio.warned = true;
                            warn!(
                                feed_id,
                                "audio config is not an AAC AudioSpecificConfig ADTS can carry"
                            );
                        }
                    }
                }
                Ok(())
            }
            FrameType::Audio => self.write_audio(feed_id, frame.capture_ts, data),
        }
    }

    fn write_video(&mut self, frame: &Frame) -> io::Result<()> {
        let feed_id = frame.feed_id;
        let data = frame.data.as_slice();
        let key = frame.frame_type == FrameType::VideoKey;
        let feed = self.feeds.entry(feed_id).or_default();
        let v = &mut feed.video;
        let Some(codec) = v.codec else {
            self.stats.video_skipped += 1;
            return Ok(());
        };
        if !media::starts_with_start_code(data) {
            self.stats.video_skipped += 1;
            if !v.warned {
                v.warned = true;
                warn!(feed_id, "video frame is not Annex B; skipped");
            }
            return Ok(());
        }
        if !key && v.need_keyframe {
            self.stats.video_skipped += 1;
            return Ok(());
        }
        let in_band = key && media::has_parameter_sets(codec, data);
        if key && !in_band && v.params.is_none() {
            // A keyframe without any parameter sets is undecodable.
            self.stats.video_skipped += 1;
            return Ok(());
        }
        let needs_file = v.file.is_none();
        if needs_file {
            let name = format!("feed{feed_id}.{}", codec.extension());
            let file = self.open(name)?;
            self.feeds
                .get_mut(&feed_id)
                .expect("inserted above")
                .video
                .file = Some(file);
        }
        let v = &mut self.feeds.get_mut(&feed_id).expect("inserted above").video;
        let out = v.file.as_mut().expect("opened above");
        let mut written = 0;
        if key {
            if in_band {
                v.params_written = true;
            } else if !v.params_written {
                let params = v.params.as_deref().expect("checked above");
                out.write_all(params)?;
                written += params.len();
                v.params_written = true;
            }
            v.need_keyframe = false;
        }
        out.write_all(data)?;
        written += data.len();
        self.stats.video_frames += 1;
        self.stats.bytes += written as u64;
        Ok(())
    }

    fn write_audio(&mut self, feed_id: u8, capture_us: u64, payload: &[u8]) -> io::Result<()> {
        let feed = self.feeds.entry(feed_id).or_default();
        let Some(asc) = feed.audio.config else {
            self.stats.audio_skipped += 1;
            return Ok(());
        };
        let Some(header) = asc.adts_header(payload.len()) else {
            self.stats.audio_skipped += 1;
            return Ok(());
        };
        let fill = match feed.audio.gaps.next(asc, capture_us) {
            Outcome::Continuous => None,
            Outcome::Fill(fill) => {
                debug!(
                    feed_id,
                    frames = fill.count,
                    "recording: audio hole filled with silence"
                );
                Some(fill)
            }
            Outcome::TooLong { missing, hole_us } => {
                self.stats.audio_gaps_unfilled += 1;
                info!(
                    feed_id,
                    missing,
                    hole_ms = hole_us / 1000,
                    "recording: audio hole longer than 2 s; not filled"
                );
                None
            }
            Outcome::Unsupported { first } => {
                self.stats.audio_gaps_unfilled += 1;
                if first {
                    warn!(
                        feed_id,
                        object_type = asc.object_type,
                        channels = asc.channel_config,
                        "recording: no silent frame for this audio config; audio holes are not filled"
                    );
                }
                None
            }
        };
        if feed.audio.file.is_none() {
            let file = self.open(format!("feed{feed_id}.aac"))?;
            self.feeds
                .get_mut(&feed_id)
                .expect("inserted above")
                .audio
                .file = Some(file);
        }
        let out = self
            .feeds
            .get_mut(&feed_id)
            .expect("inserted above")
            .audio
            .file
            .as_mut()
            .expect("opened above");
        if let Some(fill) = fill {
            let silent = asc
                .adts_header(fill.frame.len())
                .expect("a silent frame fits ADTS");
            for _ in 0..fill.count {
                out.write_all(&silent)?;
                out.write_all(fill.frame)?;
            }
            self.stats.audio_silence_frames += u64::from(fill.count);
            self.stats.bytes += u64::from(fill.count) * (silent.len() + fill.frame.len()) as u64;
        }
        out.write_all(&header)?;
        out.write_all(payload)?;
        self.stats.audio_frames += 1;
        self.stats.bytes += (header.len() + payload.len()) as u64;
        Ok(())
    }

    /// Writes buffered data to the files.
    pub fn flush(&mut self) -> io::Result<()> {
        for f in self.feeds.values_mut() {
            if let Some(w) = f.video.file.as_mut() {
                w.flush()?;
            }
            if let Some(w) = f.audio.file.as_mut() {
                w.flush()?;
            }
        }
        Ok(())
    }

    /// Flushes and closes all files.
    pub fn finish(mut self) -> io::Result<RecordingStats> {
        self.flush()?;
        for f in self.feeds.values_mut() {
            for w in [f.video.file.take(), f.audio.file.take()]
                .into_iter()
                .flatten()
            {
                w.into_inner().map_err(|e| e.into_error())?.sync_all()?;
            }
        }
        Ok(self.stats)
    }
}

#[cfg(test)]
mod tests;
