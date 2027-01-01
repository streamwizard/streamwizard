## 6. Outage handling

SRT drops anything older than its latency window and times out after a few
seconds, then needs a full reconnect; OBS media sources often take seconds
more to recover. We do better:

1. **Fast resume:** the session survives link loss; when a link returns the
   phone keeps sending and immediately sends a keyframe.
2. **Stable OBS input:** with the plugin, the connection stays up and the
   server just reports the feed state; the source holds the last frame (or
   black, or an image). The plugin does not switch scenes: the auto
   switcher switches OBS to BRB and back (SWIRL-272,
   decided 2026-11-27, §14; design of the new one: §17).
   On the SRT fallback path, the server keeps the SRT output open
   by repeating the last frame (skip frames) with silent audio and
   continuous timestamps, so OBS keeps receiving a valid stream (SWIRL-185,
   §5.3 "Video outage filler").
   Either way, the OBS input never disconnects.
3. **Last-link survival** (SWIRL-41, 2026-11-30): when only a weak link
   remains, the bitrate control drops to the 500 kbit/s video floor
   (§4.7) and the stream stays watchable. **Never audio only**
   (without a moving picture the stream has no point). If the
   queue still stands at the floor, the target goes below it, down to
   200 kbit/s, and the receiver stops NACKs whose repair cannot arrive
   (SWIRL-492, §4.7 "Below the floor"): at 500 kbit/s video, audio and
   headers fill a 700 kbit/s link, and the S24 froze for a whole 25 s
   squeeze. Measured on shown frames (after a loss nothing until the next
   keyframe), 700 kbit/s, 2 s budget, 5 runs each:
   - `crates/ingest/tests/last_link.rs` (one link, 20 s, 1 s GOP): longest
     freeze 1.1–2.1 s (the onset), about 27–28 fps, the feed stays live
     (was 7.1 s and 16 fps).
   - `crates/ingest/tests/low_bitrate.rs` (the S24 case: two links behind
     one 100 kB queue, 2 s GOP, 128 kbit/s AAC): one freeze of 2.03 s,
     starting 2.1 s into the squeeze (the budget behind capture), none
     after, 28.5 fps (was 22.9 s, 0 fps).
   - The switcher samples (`stats_bridge` `fps_falls`, one link, 25 s):
     30 fps over the last 10 s, longest freeze 1.1–2.1 s (was 6.1 s).

   Under the lowest target the stream is not watchable (300 kbit/s: 0 fps
   over the last 10 s, frozen 22 s) yet the feed state stays live, since
   it counts video packets, not frames. Switching to BRB then is the auto
   switcher's job (§14) from the samples' `fps` and `freeze_ms` (§17).
   Builds before SWIRL-492 keep their 500 kbit/s floor and still freeze
   at 700 kbit/s. On the S24 (2026-12-15, Wi-Fi and LTE, 700 kbit/s for
   25 s, 3 times): frozen 2.5, 2.2 and 1.8 s, then 30 fps.

**A stall on the only link** (SWIRL-208, 2026-11-26). A delivery stop of
more than about 1 s on a single link, followed by a slow restart, loses
audio and picture for longer than the stop at a 2 s budget (field test: 1.6 s
stop, 3.8 s audio and 4.2 s picture). Sender-side reactions (audio only
during the stall, an audio age limit, an in-flight cap) were simulated and
not adopted: the gain disappears when the restart is slow and a fixed cap
hurts clean links with a long round trip (§4.7 "Uplink stall on one
link"). A second live link carries such a stall with nothing lost (§4.6),
so point 3 above stays as it is for one link.

**Session recovery** (SWIRL-132). A session the ingest no longer serves
(restarted, spent, evicted, expired, revoked) gets no answer at all. The
phone then requests a new session. The decision is `sender::Recovery`
(sans-IO, `crates/sender/src/recovery.rs`, used by the fake phone); the
app implements the same policy (§3.4):

- Request a new session when the ingest has given **no authentic answer**
  **and the network has been usable continuously for at least 3 s**. No
  answer: the sender is *disconnected* (its 3 s idle timeout) and
  **7 s have passed since the session's last *connected* report**, so
  **about 10 s of silence** (the idle timeout comes first; at once if the
  session never connected); or it is still *connecting* 3 s
  after it started, since a session refused from the start never
  connects; or it *failed* (at once). The network condition keeps a
  network outage from causing a switch: when the network comes back, the
  old session (still live, or parked on the ingest) normally answers
  within one hello (1 s). The stall grace (SWIRL-496) is for
  cellular stalls Android does not report: in a field test (2026-12-17) data
  stopped both ways for 3–30 s while the network stayed "usable" and
  unchanged, and the 3 s rule swapped sessions on every stall, throwing
  away fast resume (below).
- At most one request in flight. Once a request is made the phone commits
  to it (creating a session revokes the old one at rest-api). A request
  without a definite answer (network error, timeout, 5xx, bad body) keeps
  the phone committed until it switches: rest-api may have created a
  session and revoked ours (field test 2026-12-17: a create timed out on the
  phone after 10 s but reached rest-api 7.7 s late), so a reconnect of the
  old sender does not end recovery; the next request goes out after the
  backoff anyway. The app shows no "reconnecting" while the old sender is
  connected meanwhile. Definite failures (401, 403, 422, 429, 503, …) keep
  the old behaviour: a connected sender ends recovery. A later "not
  signed in" pause keeps the phone committed too, even with the old sender
  connected (that session may be revoked): the request goes out once the
  login is refreshed.
- Backoff between attempts: 3, 6, 12, 24, then 30 s, counted from the end
  of the previous attempt, also after a successful switch whose new
  session stays silent (so a down ingest does not get a new session every
  3 s). It resets when a sender connects (not while a request is in
  flight or the phone is committed). The network becoming usable again
  (app: a different usable network status) clears the wait but not the
  attempt count, so a request is not held up to 30 s after the network
  returns; the 3 s stable-network rule still applies. That clear happens
  at most once per attempt that waited its full backoff (the early attempt
  it allows arms no other), so a flapping network does not bypass the
  backoff. A `Retry-After` (429) is waited out if longer, and a network
  return never clears it; a "not signed
  in" failure (401) pauses recovery until the login is refreshed (the fake
  phone stops with an error).
- **Another phone is live** (409 `live_elsewhere`, §4.2, SW-882): recovery
  ends. Before, two phones on one stream key took the stream from each other
  for as long as both ran: each one's new session revoked the other's. Now
  the phone where a person pressed Go live last keeps it. The other one
  shows "You're live on another phone" with "Stream here instead", which
  asks once as a person (without `recovering`). If that request fails
  without a definite answer, the retries are `recovering` again, so they
  can't take the stream from a phone that went live in the meantime. Every
  other answer, a plain 404 or 409 too, is retried as above. The phone that
  lost the stream only notices once the ingest drops its revoked session
  (re-check every 60 s), so it can show LIVE that much longer. The fake
  phone has no button: it reports `live_elsewhere` and asks no more.
- The switch: the new session (id, secret, ingest address) comes from the
  session endpoint exactly as at stream start; the old sender is stopped
  and its secret dropped, never reused (§4.3); a new sender starts on the
  new session and the encoder is asked for a keyframe at once. Capture
  and encoding keep running; frames produced during the switch are
  dropped, not queued.

Measured (loopback test, `crates/ingest/tests/recovery.rs`): ingest killed
and restarted on the same port, first authentic answer on the new session
3.15 s after the kill (3.0 s no-answer time, about 50 ms to notice and get
the session, then one hello interval for the ingest's lookup); a 10 s
outage both ways keeps the session, live or parked, with no new request.
With the stall grace (SWIRL-496) the restart case takes about 10 s: the
sender reports *connected* until its 3 s idle timeout, then 7 s grace
(first answer on the new session 10.11 s after the kill in the same test,
2026-12-17).

**Fast resume** (SWIRL-39, 2026-11-28). A total outage of up to the ingest's idle timeout (60 s; it was 30 s, and a 30 s outage then parked the session, which closes its SRT callers and costs OBS its 10 s reconnect) keeps the same session: no handshake, no lookup, no new session; with an OBS SRT caller connected the session is held up to 10 min more (SWIRL-287, below). When the sender goes from *disconnected* back to *connected* it asks the encoder for a keyframe once (counted in `local_keyframe_requests`); the ingest also asks for one when video resumes on a delta frame, so either one is enough. Frames are released at capture + latency budget, so the picture cannot be back sooner than the budget. Measured: loopback test `crates/ingest/tests/outage_resume.rs` (`--ignored`, 30 s outage, 800 ms budget): keyframe released 797–798 ms after the first DATA after the gap (4 runs). Rig with a real OBS (`scripts/obs-plugin/rig-outage-picture.sh --outage-len 30`, removed in SWIRL-407, 2 s budget, fake phone with 1 s keyframes): pictures back in the source 1.9 s after the network returned; the source showed them as live 2.0 s later (its "Back after" setting, removed in SWIRL-407), 3.9 s in all. No plugin reconnect. The S24 measurement is still to do.

**The OBS plugin** (SWIRL-172) follows the same idea: the restarted
ingest refuses its old session (§4.3, §11.2) and gives no answer, the
client reports *lost* after 5 s of silence (§11.4), and the plugin looks
for new credentials and starts a new client on them, make before break.
Measured on loopback (`crates/ingest/tests/plugin_recovery.rs`): lost
5.0 s after the kill; with a new dev session written at that moment, the
first frame on the new plugin session 6.2 s after the kill (the phone
had recovered on its own by then; the rest is the new subscription's
keyframe through both jitter buffers). Since the phone's stall grace
(SWIRL-496) the phone recovers about 10 s after the kill, so the first
frame comes then (11.25 s in the same test, 2026-12-17). A 3 s silence on the plugin link
keeps the session. In the portable test OBS with the fake phone and the
plugin test stack (2026-11-23): `docker restart` of the ingest, *lost*
5.0 s after the last frame, the new session written at once, the source
live again 6.1 s after the restart; the plugin's latency 2381.5 ms before
and 2382.8 ms after. A 3 s `docker pause` kept the plugin session (the
phone took a new one). On the S24 (2026-11-24, our app over home Wi-Fi,
HEVC 1080p30, same stack and OBS): the phone had a new session 3.7 s
after the `docker restart`, the plugin *lost* 5.0 s after it, the new dev
session was written 0.6 s later and the client restarted on it within
0.4 s; the source reported live 6.1 s and showed the picture 8.1 s after
the restart (the rest is the keyframe wait). The plugin's latency
2470.2 ms before and 2479.8 ms after: no jump, it follows the slow rise
the plugin number shows within any phone stream here (about +0.4 ms/s
in this run, back to 2460 ms after the pause). A 3 s `docker pause` kept
both the plugin session and the phone's session.
With the real exchange in a cloud OBS (SWIRL-226, 2026-11-28, local
manager and rest-api, rig ingest, fake phone with 1 s keyframes): the
plugin *lost* 5.0 s after the `docker restart`, its new session came
from its instance token 0.1 s later, the source was live 5.9 s and showed
the picture 6.9 s after the restart, no OBS restart; latency 2394.1 ms
before and 2393.2 ms after. The S24's 8.1 s has a longer keyframe wait.

**Session renewal** (SWIRL-140). A session expires 24 h after it was
created or last renewed (§4.2), so a running stream renews it in place
with `POST /api/live/sessions/:session_id/renew`. The id, secret, sender
and keys stay the same and nothing changes on the wire. The ingest learns
the new `expires_at` at its next re-check, or at the latest at the
re-check it runs when the old expiry arrives (§5.3). OBS sees nothing.
Moving to a new session shortly before the end (the recovery mechanism)
was rejected: OBS would see a stream restart (keyframe gate), the ingest
would have to hand its SRT output and plugin feed over between sessions,
and creating the new session revokes the old one at once. The decision
is `sender::Renewal` (sans-IO, `crates/sender/src/renewal.rs`, used by
the fake phone); the app implements the same policy in `SessionRenewal`:

- **When:** the latest answer (create or renew) gives `expires_in` = E at
  monotonic time t. The renewal is due at t + E − min(1 h, E/2), so with
  24 h it comes 1 h before the end. Timing uses the monotonic clock, so
  the phone's wall clock does not matter.
- **Only while connected:** the sender must have had an authentic answer
  within the last 3 s. A session the ingest no longer answers is never
  renewed (recovery replaces it). That is the rule §4.3 relies on.
  When the renewal is due while the sender is not connected, it waits and
  renews once the sender is connected again.
- At most one request in flight, 10 s timeout. A failure (network, 5xx,
  timeout) is retried after 5, 10, 20, 40, then every 60 s. A 429 waits
  out `Retry-After` if that is longer. Success resets the backoff and
  schedules the next renewal from the new `expires_in`.
- **404** (ended, revoked, key rotated, plan lost): stop renewing. The
  ingest ends the session and recovery takes over.
- **401:** the app refreshes its token (SWIRL-94) and retries once the
  token has changed, as recovery does. It never repeats 401s (the API
  limits failed logins) and never opens the login screen. The
  fake phone has a static token, so it pauses renewal and logs an error.
- A recovery switch starts the policy again with the new session's
  `expires_in`.
- The streamer sees nothing. Only the developer Stream test screen shows
  the renewal count.

Measured (loopback test, `crates/ingest/tests/renewal.rs`, 20 s session
lifetime, 800 ms latency budget, real UDP and a mock rest-api; 3 runs on
2026-11-23):

- re-check every 2 s, 60 s stream: 6 renewals 9.5 s apart (`expires_in`
  is rounded down, so 19 s), one create, the same session throughout,
  4728 of 4728 frames released, 0 lost, 0 late;
- renewal off (control): the ingest ends the session at expiry and the
  phone switches to a new session at about 23 s (recovery);
- re-check every 600 s, renewal only 2 s before the end: only the final
  re-check at expiry sees it, 3546 of 3546 frames, 0 lost, 0 late.

End to end on 2026-11-24 with the real local rest-api
(`LIVE_SESSION_LIFETIME_S=120`, migration `20261123120000` applied), the
ingest in WSL (60 s re-check) and the fake-phone example (real login
token): about 310 s on one session, 5 renewals about 60 s apart (each one
seen by the ingest at its next re-check), no new create, 24428 of 24428
frames, 0 lost, 0 late.

On the S24 the same day (debug APK from main, Docker ingest from main, the
phone's rest-api calls sent to a SWIRL-140 rest-api with
`LIVE_SESSION_LIFETIME_S=120` through `adb reverse`): 6:10 on one session
(the 120 s lifetime passed three times over), 6 renewals 60 s apart,
each seen by the ingest about 60 s before the old expiry, 27032 frames
released, 0 lost, 0 late, no keyframe requests; the app sent every frame
(KEY 193/193, DELTA 11340/11340, AUDIO 18093/18093). The status line said
"connected" and the notification "StreamWizard Live is streaming" at every
5 s sample: the streamer sees nothing of a renewal.

State machine (thresholds configurable per streamer):

```
live ──► degraded ──► down ──► recovering ──► live
  ▲          │          ▲          │
  └──────────┘          └──────────┘
```

A gap while recovering goes back to down, not to degraded: a flapping
link gives one down … live pair.

**On the ingest** (SWIRL-40, `crates/ingest/src/outage.rs`) every phone
session runs this machine on its feed 0. Input is video at arrival: an
authentic `DATA` packet of a video frame (key or delta), not the release
after the jitter buffer, and never the skip frames or filler the server
makes. So a dead phone shows down about 3 s after its last packet
(measured 3.07 s in `tests/outage_state.rs`), not 3 s plus the budget.
The machine starts live at the first video packet (no state before) and
is polled on the session timer. Rules: no video for `degraded_after`
(default 500 ms) is degraded; video again is live; no video for
`down_after` (3000 ms) since the last video is down; video then is
recovering; `back_after` (2000 ms, 0 = live at the first packet) of video
without a `degraded_after` gap is live, such a gap is down again.
Per streamer from the session lookup: optional `outage_degraded_ms`
(100..=10000), `outage_down_ms` (above degraded, at most 60000),
`outage_back_ms` (0..=60000); absent fields take the default, a bad or
out-of-range one gives the defaults for all three and one warning.
rest-api sends them from the stream key's nullable
`ingest_stream_keys.outage_*` columns (SWIRL-286; NULL is left out, a CHECK keeps a set
the ingest would refuse out of the table). A
re-check applies new values without resetting the state. Each change
logs one `feed state` line (session, from, to, `lasted_ms`); the stats
sample to ws-server (next to the stats) and the `session stats` line carry `feed_state`
(`live` / `degraded` / `down` / `recovering`); the plugin's slots of the
feed get `FEED_STATE` 4 degraded, 5 down, 6 recovering (live 1 as
before). The plugin shows degraded and recovering as live (its own
machine decides the picture) and down as "phone has no media". The SRT
output's `fill` (SWIRL-185) keeps OBS callers connected through the
outage (30 s and 50 s checked). Past `idle_timeout` (60 s) a session
with at least one OBS SRT caller is held live (SWIRL-287): the fill
goes on, and when the phone returns it is the same session and the same
caller. The hold ends when the last caller leaves (seen within about
1 s) or at `idle_hold_max` (`SWL_IDLE_HOLD_MAX_MS`, default 10 min, 0 =
no hold) past the idle point; the session then ends as idle (keys
parked, callers closed). Without a caller it ends at `idle_timeout` as
before; so it does when the fill does not run (`SWL_SRT_VIDEO_OUTAGE`
off or close, or timestamps other than release), since callers then get
nothing. Expiry, a 404 re-check, the stop message and shutdown end a
held session as usual. Measured (`outage_state.rs`,
`outage_of_90_s_keeps_the_caller`, `--ignored`): 90 s outage, caller
connected throughout, longest read gap 50 ms, Live again 2.1 s after
the outage ended, no idle end and no resume.

**In the OBS plugin:** no outage state (removed in SWIRL-407). The plugin had its own machine per source
(SWIRL-232, "Outage after" 3 s and "Back after" 2 s in the source's
properties) driving an away picture (SWIRL-231: hold, black or image).
Both are gone: outage handling and BRB belong to the auto switcher
(SWIRL-272), which reads the ingest's `feed_state` above. A feed that stops
(offline, unknown key, lost connection, failed client) holds its last
picture until new pictures come; only a change of the output key clears
it.

**Dropped:** uploading tunnel footage afterwards to build a gap-free archive
(SWIRL-81). The phone's own local recording
(SWIRL-122) stays.

