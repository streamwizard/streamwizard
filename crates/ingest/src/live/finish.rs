use super::*;

impl Live {
    pub(super) async fn finish(mut self, reason: EndReason) -> SessionEnd {
        // Before the plugin feed goes: it tells whether a newer session
        // replaced this one.
        let cause = self.end_cause(Some(reason));
        // The feed goes offline for plugins now; the frames flushed below
        // only go to the recording.
        let plugin_audio = self.plugin.take().map(|p| p.audio_stats());
        // The phone's stop ends the stream right after its last packets:
        // one last sample carries them (SWIRL-137).
        if reason == EndReason::Stopped {
            let now = Instant::now();
            if let Some(r) = self.report.as_mut() {
                r.next = now;
            }
            self.report_tick(now);
        }
        // rest-api hears of the end now too (the worker posts it).
        self.end_report(cause);
        // Release the complete frames still held in the jitter buffer (at
        // most one latency budget) into the recording; nothing is sent.
        if self.reply_link.is_some() {
            let latency = self.latency_us();
            let late = self.now_us(Instant::now()) + latency + 1_000_000;
            self.receiver.poll(late);
            while self.receiver.poll_transmit().is_some() {}
            while let Some(ev) = self.receiver.poll_event() {
                if matches!(ev, ReceiverEvent::Frame(_)) {
                    self.on_event(ev);
                }
            }
        }
        // The SRT output and its OBS callers close now, not after the
        // recording's files (SWIRL-137); the plugin feed went above.
        let obs = self.obs.take().map(|(out, _registration)| {
            if reason == EndReason::Stopped {
                out.end_of_stream();
            }
            out.stats()
        });
        // Waits for the writer to drain its queue and close the files.
        let (rec_dropped, rec) = match self.recording.take() {
            Some(rec) => (rec.dropped(), rec.finish().await),
            None => (0, None),
        };
        if let Some(e) = rec.as_ref().and_then(|r| r.close_error.as_ref()) {
            error!(session = %self.id, error = %e, "recording could not be closed");
        }
        let rec_dir = rec
            .as_ref()
            .and_then(|r| r.dir.as_ref())
            .map(|d| d.display().to_string());
        let rec_stopped = rec.as_ref().and_then(|r| r.stopped).map(|s| s.as_str());
        let rec_stats = rec.as_ref().map(|r| r.stats);
        let c = self.counters;
        let r = self.receiver.stats();
        let end_us = self.now_us(Instant::now());
        let b = self.bitrate.stats(end_us);
        // Waits for the writer to write the end line and close the file.
        let bitrate_trace_dropped = match self.bitrate_trace.take() {
            Some(t) => {
                let dropped = t.dropped();
                t.finish(end_us, b.cuts).await;
                Some(dropped)
            }
            None => None,
        };
        info!(
            session = %self.id,
            reason = reason.as_str(),
            latency_ms = self.latency_us() / 1000,
            datagrams = c.datagrams,
            opened = c.opened,
            auth_failed = c.auth_failed,
            replayed = c.replayed,
            frames = c.frames,
            lost = c.lost,
            late = c.late,
            nacks = r.gaps.nack_packets,
            keyframe_requests = c.keyframe_requests,
            keyframe_skipped = self.keyframes.stats().skipped,
            keyframe_joins_over_budget = self.keyframes.stats().joins_over_budget,
            recording = rec_dir.as_deref().unwrap_or("-"),
            rec_stopped = rec_stopped.unwrap_or("-"),
            rec_dropped,
            obs_callers = obs.map_or(0, |o| o.callers),
            ts_video_frames = obs.map_or(0, |o| o.video_frames),
            ts_audio_frames = obs.map_or(0, |o| o.audio_frames),
            ts_audio_silence_frames = obs.map_or(0, |o| o.audio_silence_frames),
            ts_audio_gaps_unfilled = obs.map_or(0, |o| o.audio_gaps_unfilled),
            ts_audio_drift_dropped = obs.map_or(0, |o| o.audio_drift_dropped),
            ts_audio_drift_inserted = obs.map_or(0, |o| o.audio_drift_inserted),
            ts_audio_resyncs = obs.map_or(0, |o| o.audio_resyncs),
            ts_video_outages = obs.map_or(0, |o| o.video_outages),
            ts_video_fills = obs.map_or(0, |o| o.video_fills),
            ts_video_fill_frames = obs.map_or(0, |o| o.video_fill_frames),
            ts_audio_fill_frames = obs.map_or(0, |o| o.audio_fill_frames),
            ts_handovers_in = obs.map_or(0, |o| o.handovers_in),
            ts_handovers_out = obs.map_or(0, |o| o.handovers_out),
            rec_audio_silence_frames = rec_stats.map_or(0, |s| s.audio_silence_frames),
            plugin_audio_silence_frames = plugin_audio.map_or(0, |a| a.silence_frames),
            plugin_audio_gaps_unfilled = plugin_audio.map_or(0, |a| a.gaps_unfilled),
            plugin_audio_drift_dropped = plugin_audio.map_or(0, |a| a.drift_dropped),
            plugin_audio_drift_inserted = plugin_audio.map_or(0, |a| a.drift_inserted),
            plugin_audio_resyncs = plugin_audio.map_or(0, |a| a.resyncs),
            target_kbps = b.target_kbps,
            min_target_kbps = b.min_target_kbps,
            queue_ms = %or_dash(b.queue_ms.map(|q| format!("{q:.1}"))),
            recv_kbps = b.recv_kbps,
            cuts = b.cuts,
            feedback_sent = c.feedback,
            bitrate_trace_dropped = %or_dash(bitrate_trace_dropped),
            "session ended"
        );
        let links = self
            .links
            .iter_mut()
            .map(|(id, l)| {
                let probes = l.prober.stats();
                serde_json::json!({
                    "link_id": id,
                    "kind": l.kind.map(|k| format!("{k:?}")),
                    "addr": l.addr.to_string(),
                    "packets": l.packets,
                    "state": l.state(),
                    "srtt_us": l.rtt.srtt_us(),
                    "rtt_min_us": l.rtt.min_us(),
                    "rtt_samples": l.rtt.samples(),
                    "probes_sent": probes.sent,
                    "probe_replies": probes.replies,
                    "data_packets": l.data_packets,
                    "duplicates": l.duplicates,
                    "recv_kbps": l.recv_kbps(end_us),
                    "downs": l.downs,
                    "ups": l.ups,
                })
            })
            .collect::<Vec<_>>();
        let reply = serde_json::json!({
            "link": self.reply_link,
            "switches": c.reply_link_switches,
            "link_downs": c.link_downs,
            "link_ups": c.link_ups,
        });
        if let Some(trace) = self.trace.as_mut() {
            let rs = rec_stats.unwrap_or_default();
            // Built apart: one json! for the whole line passes the macro
            // recursion limit.
            let clock_sync = serde_json::json!({
                "synced": self.receiver.clock_sync().is_synced(),
                "samples": r.clock_sync.samples,
                "inconsistent": r.clock_sync.inconsistent,
                "resets": r.clock_sync.resets,
            });
            let bitrate = serde_json::json!({
                "enabled": self.bitrate.config().enabled,
                "fixed_kbps": self.bitrate.fixed_target(),
                "ctl_target_kbps": b.ctl_target_kbps,
                "trace_dropped": bitrate_trace_dropped,
                "max_kbps": self.ceiling.kbps,
                "max_source": self.ceiling.source.as_str(),
                "target_kbps": b.target_kbps,
                "min_target_kbps": b.min_target_kbps,
                "queue_ms": b.queue_ms,
                "recv_kbps": b.recv_kbps,
                "loss_permyriad": b.loss_permyriad,
                "cuts": b.cuts,
                "feedback_sent": c.feedback,
            });
            let ts = obs.map(|o| {
                serde_json::json!({
                    "callers": o.callers,
                    "video_frames": o.video_frames,
                    "audio_frames": o.audio_frames,
                    "audio_silence_frames": o.audio_silence_frames,
                    "audio_gaps_unfilled": o.audio_gaps_unfilled,
                    "audio_drift_dropped": o.audio_drift_dropped,
                    "audio_drift_inserted": o.audio_drift_inserted,
                    "audio_resyncs": o.audio_resyncs,
                    "video_outages": o.video_outages,
                    "video_fills": o.video_fills,
                    "video_fill_frames": o.video_fill_frames,
                    "audio_fill_frames": o.audio_fill_frames,
                    "handovers_in": o.handovers_in,
                    "handovers_out": o.handovers_out,
                })
            });
            let plugin = plugin_audio.map(|a| {
                serde_json::json!({
                    "audio_silence_frames": a.silence_frames,
                    "audio_gaps_unfilled": a.gaps_unfilled,
                    "audio_drift_dropped": a.drift_dropped,
                    "audio_drift_inserted": a.drift_inserted,
                    "audio_resyncs": a.resyncs,
                })
            });
            let mut line = serde_json::json!({
                "reason": reason.as_str(),
                "latency_ms": self.receiver.latency_us() / 1000,
                "latency_source": self.budget.source.as_str(),
                "datagrams_in": c.datagrams,
                "opened": c.opened,
                "auth_failed": c.auth_failed,
                "replayed": c.replayed,
                "too_old": c.too_old,
                "malformed": c.malformed,
                "decode_errors": c.decode_errors,
                "ignored": c.ignored,
                "datagrams_out": c.sent,
                "send_failed": c.send_failed,
                "link_rebinds": c.rebinds,
                "frames_released": c.frames,
                "frames_lost": c.lost,
                "frames_late": c.late,
                "keyframe_requests": c.keyframe_requests,
                "data_packets": r.data_packets,
                "too_late_packets": r.too_late_packets,
                "gap_missing": r.gaps.missing,
                "gap_recovered": r.gaps.recovered,
                "gap_given_up": r.gaps.given_up,
                "nack_packets": r.gaps.nack_packets,
                "nacked_seqs": r.gaps.nacked_seqs,
                "ack_packets": r.gaps.ack_packets,
                "srtt_us": self.receiver.rtt().srtt_us(),
                "clock_sync": clock_sync,
                "bitrate": bitrate,
                "links": links,
                "recording": {
                    "video_frames": rs.video_frames,
                    "audio_frames": rs.audio_frames,
                    "config_frames": rs.config_frames,
                    "video_skipped": rs.video_skipped,
                    "audio_skipped": rs.audio_skipped,
                    "audio_silence_frames": rs.audio_silence_frames,
                    "audio_gaps_unfilled": rs.audio_gaps_unfilled,
                    "bytes": rs.bytes,
                    "dropped": rec_dropped,
                    "stopped": rec_stopped,
                },
                "ts": ts,
                "plugin": plugin,
            });
            // Apart: the macro's recursion limit again.
            line["reply"] = reply;
            line["too_early_packets"] = r.too_early_packets.into();
            line["playout_overflow"] = r.playout.overflow.into();
            line["playout_feed_limit"] = r.playout.feed_limit.into();
            if self.budget.max_us.is_some() {
                line["latency_start_ms"] = (self.budget.latency_us / 1000).into();
            }
            let kf = self.keyframes.stats();
            line["keyframe_policy"] = serde_json::json!({
                "skipped": kf.skipped,
                "joins": kf.joins,
                "joins_over_budget": kf.joins_over_budget,
                "interval_ms": self.keyframes.estimate().map(|d| d.as_millis() as u64),
            });
            trace.stats(&line);
            trace.flush();
        }
        SessionEnd {
            id: self.id,
            reason,
            lease: self.lease,
            expires_at: self.expires_at,
        }
    }
}
