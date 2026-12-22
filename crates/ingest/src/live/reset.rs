//! The jump back to the start latency budget after an auto-grow
//! ([`grow`](super::grow), §4.5; SWIRL-375, live again in SWIRL-426). One
//! entry point, [`Live::reset_latency`], for every trigger: the streamer's
//! dashboard (ws-server's `reset_latency` on the node's socket,
//! [`ws_report`](crate::ws_report)) and the app.
//!
//! The receiver drops the held frames already past their new release time
//! (no burst, no catch-up); the video loss makes the outputs skip deltas
//! until a keyframe (requested), and [`JumpGate`] holds audio back from
//! every output (SRT, plugin feed, recording) until feed 0's next
//! keyframe. A no-op without auto-grow or at the start budget, so repeated
//! resets are safe. The outage episode ends with it; a silence that goes
//! on opens a new one and grows again from there.

use super::*;

/// After a reset, until feed 0's next keyframe is released: audio frames
/// held back from the outputs.
#[derive(Debug, Default)]
pub(super) struct JumpGate {
    pub(super) dropped_audio: u64,
}

/// The budget a reset goes to: `None` without auto-grow or when the
/// budget in use (`current_us`) is the start one.
pub(super) fn reset_target(budget: &Budget, current_us: u64) -> Option<u64> {
    budget.max_us?;
    (current_us != budget.latency_us).then_some(budget.latency_us)
}

impl Live {
    /// Jumps back to the start budget (module docs).
    pub(super) fn reset_latency(&mut self, now: Instant, reason: &'static str) {
        let old = self.latency_us();
        // Stopping: the drain releases the tail at the budget it has.
        if self.drain_until.is_some() {
            debug!(session = %self.id, reason, "latency reset: session is draining");
            return;
        }
        let Some(start) = reset_target(&self.budget, old) else {
            debug!(session = %self.id, reason, "latency reset: nothing to reset");
            return;
        };
        let dropped = self.receiver.set_latency_us(start, self.now_us(now));
        self.step_outputs(old, start);
        // Its gaps are past their new deadlines: they would grow the budget
        // straight back.
        self.backlog_edge = None;
        // Frames past their new deadline, complete (dropped now) or still in
        // reassembly (given up at the next poll), break the video: hold audio
        // until the keyframe. Nothing held: the stream goes on unbroken.
        if dropped > 0 || self.receiver.holds_frames() {
            self.jump_gate = Some(JumpGate::default());
        }
        // Always asked for (rate limited like any repair wish): cheap, and it
        // ends the gate sooner when there is one.
        self.obs_keyframe_wanted = true;
        info!(
            session = %self.id,
            from_ms = old / 1000,
            to_ms = start / 1000,
            dropped_frames = dropped,
            reason,
            "latency budget reset; outputs resume at the next keyframe"
        );
    }

    /// Whether a released frame is held back by the jump gate.
    pub(super) fn jump_gate_holds(&mut self, frame: &protocol::Frame) -> bool {
        let Some(gate) = self.jump_gate.as_mut() else {
            return false;
        };
        match frame.frame_type {
            protocol::FrameType::Audio => {
                gate.dropped_audio += 1;
                true
            }
            protocol::FrameType::VideoKey if frame.feed_id == 0 => {
                info!(
                    session = %self.id,
                    dropped_audio = gate.dropped_audio,
                    "latency reset: outputs resume at a keyframe"
                );
                self.jump_gate = None;
                false
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::grow::grown_budget;
    use super::*;

    const S: u64 = 1_000_000;

    fn budget(max_us: Option<u64>) -> Budget {
        Budget {
            latency_us: 2 * S,
            max_us,
            source: BudgetSource::Session,
        }
    }

    #[test]
    fn nothing_to_reset_without_auto_grow_or_at_the_start() {
        assert_eq!(reset_target(&budget(None), 2 * S), None);
        assert_eq!(reset_target(&budget(Some(10 * S)), 2 * S), None);
    }

    /// After a grow: back to the start; a second reset is a no-op. The
    /// outputs' step and the gate are covered end to end in
    /// tests/srt_auto_grow.rs (SWIRL-391).
    #[test]
    fn reset_after_a_grow_steps_back_to_the_start() {
        let b = budget(Some(10 * S));
        let grown = grown_budget(b.latency_us, 10 * S, 6 * S).unwrap();
        assert_eq!(grown, 7 * S);
        let start = reset_target(&b, grown).unwrap();
        assert_eq!(start, 2 * S);
        // The receiver at the start budget again; a second reset is a no-op.
        let mut rx = Receiver::with_latency_max(
            ReliabilityConfig {
                latency_us: start,
                ..ReliabilityConfig::default()
            },
            10 * S,
        )
        .unwrap();
        rx.set_latency_us(grown, 0);
        rx.set_latency_us(start, 0);
        assert_eq!(rx.latency_us(), start);
        assert_eq!(reset_target(&b, rx.latency_us()), None);
    }
}
