//! Per-slot start gate: a slot's media starts at a keyframe with its
//! parameter sets, so the plugin can decode from the first frame.
//!
//! While waiting, the slot keeps the latest `VIDEO_CONFIG` and
//! `AUDIO_CONFIG` and drops everything else. The first keyframe with a
//! known video config opens the gate: video config, audio config (if any)
//! and the keyframe go out together. After that every frame passes. A new
//! source feed (another session took the key) or a gap (a lost video frame
//! upstream, or frames dropped for this connection) closes the gate again.
//! An audio-only feed never opens it (like the MPEG-TS output).

use std::sync::Arc;

use protocol::{Frame, FrameType};

use super::registry::FeedHandle;

#[derive(Debug, Default)]
pub(crate) struct SlotGate {
    source: Option<FeedHandle>,
    open: bool,
    video_config: Option<Arc<Frame>>,
    audio_config: Option<Arc<Frame>>,
}

impl SlotGate {
    /// Frames to send for `frame` of `feed`, in order. Empty while closed.
    pub(crate) fn push(&mut self, feed: FeedHandle, frame: &Arc<Frame>) -> Vec<Arc<Frame>> {
        if self.source != Some(feed) {
            *self = Self {
                source: Some(feed),
                ..Self::default()
            };
        }
        match frame.frame_type {
            FrameType::VideoConfig => self.video_config = Some(frame.clone()),
            FrameType::AudioConfig => self.audio_config = Some(frame.clone()),
            _ => {}
        }
        if self.open {
            return vec![frame.clone()];
        }
        if frame.frame_type != FrameType::VideoKey {
            return Vec::new();
        }
        let Some(vc) = self.video_config.clone() else {
            return Vec::new();
        };
        self.open = true;
        let mut out = vec![vc];
        out.extend(self.audio_config.clone());
        out.push(frame.clone());
        out
    }

    /// Wait for the next keyframe again (configs are kept).
    pub(crate) fn close(&mut self) {
        self.open = false;
    }

    #[cfg(test)]
    pub(crate) fn is_open(&self) -> bool {
        self.open
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(t: FrameType, n: u32) -> Arc<Frame> {
        Arc::new(Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: n,
            capture_ts: u64::from(n),
            frame_type: t,
            priority: 0,
            data: vec![n as u8],
        })
    }

    fn types(v: &[Arc<Frame>]) -> Vec<(FrameType, u32)> {
        v.iter().map(|f| (f.frame_type, f.frame_seq)).collect()
    }

    use FrameType::*;

    #[test]
    fn opens_at_first_keyframe_with_configs() {
        let mut g = SlotGate::default();
        assert!(g.push(1, &f(Audio, 0)).is_empty());
        assert!(g.push(1, &f(AudioConfig, 1)).is_empty());
        assert!(g.push(1, &f(VideoDelta, 2)).is_empty());
        // A keyframe without a video config does not open it.
        assert!(g.push(1, &f(VideoKey, 3)).is_empty());
        assert!(g.push(1, &f(VideoConfig, 4)).is_empty());
        assert!(!g.is_open());
        assert_eq!(
            types(&g.push(1, &f(VideoKey, 5))),
            [(VideoConfig, 4), (AudioConfig, 1), (VideoKey, 5)]
        );
        assert!(g.is_open());
        assert_eq!(types(&g.push(1, &f(Audio, 6))), [(Audio, 6)]);
        assert_eq!(types(&g.push(1, &f(VideoConfig, 7))), [(VideoConfig, 7)]);
    }

    #[test]
    fn close_waits_for_the_next_keyframe() {
        let mut g = SlotGate::default();
        g.push(1, &f(VideoConfig, 0));
        assert_eq!(g.push(1, &f(VideoKey, 1)).len(), 2, "no audio config");
        g.close();
        assert!(g.push(1, &f(VideoDelta, 2)).is_empty());
        assert!(g.push(1, &f(Audio, 3)).is_empty());
        assert_eq!(
            types(&g.push(1, &f(VideoKey, 4))),
            [(VideoConfig, 0), (VideoKey, 4)]
        );
    }

    #[test]
    fn a_new_source_starts_over() {
        let mut g = SlotGate::default();
        g.push(1, &f(VideoConfig, 0));
        g.push(1, &f(VideoKey, 1));
        assert!(g.is_open());
        // Another session took the key: its configs, its keyframe.
        assert!(g.push(2, &f(VideoKey, 0)).is_empty());
        assert!(!g.is_open());
        g.push(2, &f(VideoConfig, 1));
        assert_eq!(
            types(&g.push(2, &f(VideoKey, 2))),
            [(VideoConfig, 1), (VideoKey, 2)]
        );
    }
}
