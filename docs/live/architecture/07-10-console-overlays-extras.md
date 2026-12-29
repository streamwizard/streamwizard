## 7. Phone as production console

**Operate only** for now: no editing of scenes or overlays from the phone.

### 7.1 Commands

Decided 2026-12-08 (SWIRL-431): the phone talks to the
node (obs-instance-manager) directly over one scoped websocket. rest-api
only hands out the ticket. No own control service.

This replaces the earlier choice (SWIRL-419:
every command through rest-api, state back over ws-server). Reason: on
that path each new command or state needed code in rest-api, the node,
ws-server and the phone. On the direct socket it needs phone code plus
one line in the node's allowlist.

```
Phone ──POST /api/live/cloud-obs/session──► rest-api ──60 s node token (obs:command)──► node: POST /obs/instances/:id/ws-ticket
  ▲                                         (login, instance, rate limit)                  (single-use ticket, 30 s)
  └──────────────── { wsUrl } ◄────────────────┘

Phone ◄══ obs-websocket v5 (requests and events) ══► node: /obs/instances/:id/ws?ticket=… ◄══► Cloud OBS
                                                     (logs in to OBS itself, allowlist per request)
```

- rest-api is the gatekeeper at connect time: Supabase session, the
  user's running instance, the Cloud OBS plan, rate limit. It signs a 60 s node token with
  scope `obs:command`, the instance id and the user id (`sub`), and
  swaps it at the node for a single-use ticket.
- The phone never holds the OBS password, a node token or the node key.
  It gets only the ticket, inside the socket URL.
- The node answers the obs-websocket login itself and forwards a request
  only when its type is on the allowlist (now: `GetSceneList` and
  `SetCurrentProgramScene`; any other request gets an op 7 with code
  204). A leaked ticket must not stop the stream or toggle sources. Anything that is not
  Identify or a request closes the socket. It logs who sent what.
- Commands and state share the socket: the phone subscribes to the
  obs-websocket events it needs. It asks for Scenes (1<<2) and SceneItems
  (1<<7), `eventSubscriptions` 132; the node lets only Scenes through. A
  new feature is one allowlist line plus phone code.
- The phone keeps the socket open while the live view shows or the stream
  runs, and Cloud OBS runs (SWIRL-50, one owner: `CloudObsLink`). So the
  streaming notification can show the program scene and buttons for the
  first three scenes, also on the lock screen.
- Scene switcher (SWIRL-50): glove-sized scene tiles (on air: tinted tile
  plus the label "ON AIR"). The app also has on/off switches for the
  program scene's top-level sources (a group is one switch), but they do
  not work: the node refuses `GetSceneItemList` and `SetSceneItemEnabled`
  on this socket.
- The node still forwards scene changes to ws-server
  (`streamwizard.obs_scene_changed`): custom overlay widgets use that
  event. The phone no longer does.
- Who did what: a program scene switch this phone did not ask for shows
  as "Scene → BRB · switched elsewhere" in the live view's hint. No name
  until moderators are on this path (SWIRL-61).
- Later: the web deck moves onto the scoped socket. The auto switcher
  sends its commands through rest-api and holds no key (§17.2).

### 7.2 Privacy button

One tap, three layers, so privacy never depends on a command arriving:

1. The phone immediately stops sending real video, locally, with no network
   round trip.
2. The phone switches OBS to the privacy scene.
3. If its OBS websocket is down at that moment, the message also goes with
   the stream over every link, and the server switches.

Available in both modes.

Layer 1 is built (SWIRL-379), as one of the stream covers "Privacy screen"
and "Starting soon", each one tap on the live rail:

- While a cover is on, the GL stage (`media/gl/GlRotateStage`) draws a card
  painted in the app into the stream instead of the camera. It replaces PiP
  and the web overlay too.
- The camera keeps running and its timestamps keep timing the encoder, so
  video keeps flowing (no audio-only). The preview shows the camera, with a
  "Viewers see: …" pill.
- Both covers mute the mic. Turning the cover off restores the mute state
  from before, or the last mute or unmute by hand during the cover.
- When the stage is bypassed or missing, `CoverFrameGate` drops all video
  captured after the tap until an encoder with the stage runs. A cover with
  no stage pauses video rather than stream the camera.

Layer 2 is built on the phone (SWIRL-51), over the scoped Cloud OBS socket
(§7.1), not by the server:

- Setting "Privacy scene" (Settings, Video tab): one Cloud OBS scene, saved
  by uuid plus its name for display, default none. No scene set: only the
  cover.
- Privacy cover on: the phone remembers the program scene, switches to the
  privacy scene and holds it, also with the live view closed and the screen
  locked. Confirmed when the program scene is the privacy scene (switch
  answer or `CurrentProgramSceneChanged`).
- Retry: no answer, an error or `RATE_LIMITED` is tried again after 1 s,
  doubling to 5 s, until confirmed; never a second switch while one is on its
  way. A reconnect re-checks (the reload on connect) and switches back.
- Hold: a switch elsewhere is switched back; the phone's scene tiles and
  notification buttons do not switch ("Turn off privacy to switch scenes").
  `UNKNOWN_SCENE` stops the tries; the cover stays.
- While privacy is on the phone wins, but it backs off so it does not fight
  another switcher at full speed: a switch away soon after the last one is
  answered after 1 s, doubling to 5 s; after 10 s held, at once again.
- Off (or Starting soon): back to the scene from before, if OBS is still on
  the scene the hold held (even if the setting changed meanwhile) and the
  scene from before still exists; otherwise OBS stays as it is. When that
  leaves OBS on the privacy scene, the live view and the notification say so
  ("Pick a scene."); a way back that is still being tried says that once.
- The cover pill says the OBS side: switching, on privacy scene, not
  confirmed, no privacy scene set, or privacy scene gone.

Layer 3 is a backup for a websocket that is down at the tap (SWIRL-441):
the phone also sends the scene over SWL and the server sets it, §17.8.

**Privacy survives an app restart (SWIRL-441).** The app saves that privacy
is on, and the scene from before. After a crash or restart the cover and the
muted mic are in the controller's first state, so no camera frame can go out
first, and the OBS hold starts again. Only the streamer's tap turns it off;
a new stream, "Reset settings" or signing out does not. "Starting soon" is
not saved. A way back to the old scene that could not run yet (socket down)
is saved too. With the socket down at the tap, the scene from before is the
last one the app saw.

### 7.3 OBS output preview

1. Live return feed over the protocol (see 4.9).
2. Optional return audio of the mix.

Snapshots via obs-websocket `GetSourceScreenshot` were dropped (SWIRL-54).

## 8. Local overlays and alerts

- Web overlays on the phone are a list. Each is either a StreamWizard overlay
  scene (picked from a dropdown of the user's scenes) or a custom URL for a
  third-party tool (Sound Alerts, StreamElements, ...). They show in a
  transparent WebView over the camera preview or in control mode. A
  StreamWizard scene gets the same ws-server overlay events as cloud OBS.
- Each overlay has a "send with stream" switch. Off: the overlay shows on the
  phone only. On: the overlay is drawn into the video on the phone, as one
  more layer in the GL stage in front of the encoder
  (`media/gl/GlRotateStage`, see 3.3). Overlay frames are latched, so the
  encoder keeps the camera's timing. The page runs in a WebView that is
  never attached to a window, software-drawn on the main thread at 15 fps
  into the stage's overlay input (the route that works on Samsung: a
  hardware canvas and a VirtualDisplay both draw nothing there). Any number
  of overlays can be on and in the stream (SWIRL-464: streamers mix providers, each its own URL). Each stream overlay
  runs its own page; one painter draws them all in list order (last on top)
  into the stage's single overlay input, which covers the stream frame
  (its aspect, at most 1920x1080 pixels); each page draws itself at its
  placement (`overlay/StreamOverlayPainter`). A frame is drawn only when a page asked
  for a redraw (its WebView invalidated) or once a second anyway (SWIRL-476
  switch 8, on by default since SWIRL-499): idle pages such as alert boxes
  cost almost nothing (S24, 4 idle pages: main thread 25 % to 13 %, 4.09 W
  to 3.89 W). A per-page bitmap cache was tried and dropped: copying a
  full-frame bitmap costs more main-thread time than drawing an idle page.
  A page fault (crash, address not
  allowed, no WebView) drops that overlay only and is told once per run by
  its name; a GL fault on the shared input drops all stream overlays, never
  the stream. No hard limit: the Overlays tab warns from two overlays on
  that each one adds load, heat and battery use. Cost: more phone load and heat, and
  overlay text gets blurry when the bitrate drops. Overlays in the stream no
  longer need cloud OBS (epic SWIRL-6, overlay host SWIRL-62, send with
  stream SWIRL-358).
- Chat is built into the app (native). It is fed by the app's own ws-server
  subscriber socket with the logged-in user's token, so a streamer with no
  overlay can still read chat. Follows, subs, cheers and raids show as lines
  in that chat (SWIRL-64). The token goes in an `Authorization: Bearer`
  header, never in the URL. The socket runs only while the live view shows
  and the chat switch is on, so it uses no data in the background.
- Per-widget settings (show, sound, hide), e.g. alert box on, scene-specific
  widgets off.
- "Share location with this overlay" (SWIRL-387): a per-overlay switch, off
  by default. Turning it on asks for the Android location permission (fine or
  coarse; foreground only, no background location). While it is on, only that
  overlay's own scheme and host get `navigator.geolocation`; iframes from
  another origin and every other permission request stay denied, and a grant
  is never kept by the WebView (checked again on each request). Needed for third-party SRT/SRTLA servers,
  where our timed GPS metadata (SWIRL-69) never reaches the overlay.
  Positions are never logged.
- Placement and layouts (SWIRL-65). Each overlay has a placement: its centre
  and size in fractions of the video frame (size 1 = fitted, aspect kept;
  none = fitted and centred as before). One function (`placementRect`)
  places it on the phone and in the stream, so viewers get what the phone
  shows; a move repaints, never reloads a page. Placement is edited in the
  layout canvas, a full-screen mode of the live view (rail button before
  live, or Settings > Overlays > Edit layout; never while live): drag,
  pinch, snap to centre lines and edges, camera picture on or off, add
  overlays and remove them from the layout (deleting an overlay from the app
  is only in Settings > Overlays). While it is open the canvas draws every shown overlay
  itself and the GL stage leaves the stream overlays out of the preview, so
  each shows once. Layouts are named sets ("Walking", "Bike") of per-overlay
  on, in-stream and placement, saved on the phone next to the overlay list
  (ids only, no URLs). The overlay list stays the live state; the layout in
  use is that list (saved on every change) and is copied into its entry
  when another layout takes over. Editing layouts on the web dashboard is a
  separate ticket (overlay URLs never leave the phone today).
- Crop, opacity, turn and order (SWIRL-513). The placement also holds a crop
  per edge (fractions of the page), an opacity and a turn (degrees,
  clockwise); old saves load with none. Its centre is the centre of what
  the crop leaves, and the turn is about that point, on the phone
  (graphicsLayer) and in the stream (software canvas) alike. In the canvas:
  Crop mode drags an edge, an opacity slider, a two-finger twist (snaps to
  quarter turns while snapping is on) and a Rotate 90° button. Bring to
  front and Send to back move the overlay in the one overlay list, so the
  stacking order is the same in every layout. Outside the canvas the live
  view still draws phone-only overlays above the stream ones, whatever the
  order. A see-through stream overlay costs one layer the size of its
  visible part per painted frame.

### 8.1 Latency-compensated alerts

Alerts play from the phone: an overlay drawn into the video on the phone
("send with stream") is already in sync with the streamer's reaction and
needs no compensation. Delaying alerts in cloud OBS by the measured latency
was dropped (SWIRL-68, 2026-12-09); most streamers play alerts from the phone.
If the same overlay is also in a cloud OBS scene, the alert shows twice.

Timed metadata (GPS, speed, heart rate) works the same way: released to
overlays with the video's delay so they match the picture.

### 8.2 Audio rule

A phone speaker would be picked up by the camera mic and viewers would hear
alerts twice. Each overlay's sound mode handles this (SWIRL-363): the default
"Only viewers" mixes the sound into the stream audio and never plays on the
phone, earbuds or not. "Only me" and "Both" play through the speaker when no
earbuds are in; that is the user's choice: the mixer warns, no vibration
(separate earbuds-only rule dropped, SWIRL-66, 2026-12-09).

Web overlays on the phone (SWIRL-359): each overlay has its own volume and
mute in the live audio panel, saved with the overlay.

- **Mute is native** (`WebViewCompat.setAudioMuted`): on when the overlay is
  muted, its volume is 0, or its mode is "Only viewers". A page cannot get
  around it.
- **Volume is set inside the page**, because a WebView has no volume: a
  script injected into every frame at document start scales media elements
  and Web Audio output. The app sends the value to each frame through a web
  message listener. A page the script does not cover plays at full volume
  where the phone plays it; in "Only viewers" the native mute still holds.
- "Earbuds" means where media is routed now (Android 13+), not what is
  connected. They only decide the speaker warning below, not where the sound
  goes. A Bluetooth speaker counts as earbuds, so no warning shows for it.
- A WebView without these features keeps overlays silent.

**Overlay sound in the stream** (spike SWIRL-360, build SWIRL-363). Each
overlay has a sound mode and its own stream volume:

- **Mic only**: no tap. Earbuds play it; without earbuds the speaker plays it
  and the mic picks it up.
- **Stream only** (default): the stream gets clean sound. The phone stays
  silent, earbuds or not (2026-12-10).
- **Both**: the stream gets clean sound, and earbuds or the speaker play it
  (a wireless mic does not hear the speaker).
- Speaker on (Mic only or Both, no earbuds) shows a warning: the SWIRL-66
  override, for this phone's overlays. Mute silences both.

How: the injected script taps the page's Web Audio **before** its local gain
and sends PCM to the app; the app mixes it into the mic audio on the encoder
thread after the mic mute, so a muted mic still carries alerts. Chosen over
Android playback capture (`AudioPlaybackCapture`): that needs a consent prompt
every stream and a media-projection service, and only captures sound that
really plays, so without earbuds the speaker would play into the mic. Cloud
OBS carrying the sound only works for overlays in a cloud OBS scene, not for
"send with stream".

- Only one page per overlay makes sound: the stream page when "send with
  stream" is on, else the phone page.
- Tap protocol (SWIRL-363): the app sends `"tap:1"` / `"tap:0"` to each
  frame after its hello. The page sends Int16 PCM as ArrayBuffer web
  messages: byte 0 version 1, byte 1 channels (1 or 2), byte 2 stream id
  (one per tapped AudioContext in the frame, 0..3), byte 3 zero, bytes 4..7
  sample rate (uint32 LE), then at most 4096 interleaved frames; silent
  blocks are not sent; the processor size follows the context rate (256,
  512 or 2048 frames) so a block stays well under the sync delay. The app
  drops anything else, drops a block whose end would land more than twice
  the sync delay ahead (a flood), and caps each (frame, stream) ring at
  500 ms. Media elements are routed into Web Audio
  only while the tap is on, and never a cross-origin one without
  `crossOrigin` (it would go silent).
- Sync: the overlay sound is delayed to line up with its picture in the
  stream (`OVERLAY_SYNC_DELAY_MS`, 50 ms jitter buffer; mic and denoise
  delays shift the mic stamps). Tuned on the S24 (2026-12-04): at 100 ms
  the sound came about 100 ms after its picture, at 50 ms +43 to +54 ms
  (median), with no dropouts.
- CORS: a media element routed into Web Audio goes silent when its file is
  cross-origin without CORS. Sound Alerts plays through Web Audio (Howler,
  files fetched with CORS) on Android, so it taps cleanly. The StreamWizard
  alert widget must set `crossOrigin` on its `Audio` (the CDN already sends
  the header).
- Limits: a phone-only overlay stops sounding in the background (its page
  unloads); `speechSynthesis` cannot be tapped; no mic permission means no
  audio pipeline; an overlay also in a cloud OBS scene sounds twice. At
  most 4 open AudioContexts of a frame are tapped (a closed one frees its
  stream id). An element that is routed stays routed: if the page later
  points it at a cross-origin file without CORS, it goes silent (phone and
  stream).

## 9. Second phone as extra link

The control phone can carry part of the camera phone's traffic over its own
carrier:

```
Camera phone ─┬─ 5G (carrier A) ──────────────────────────────► ingest
              └─ local Wi-Fi ─► control phone ─ 5G (carrier B) ─► ingest
```

1. **Hotspot (MVP):** the camera phone joins the control phone's hotspot as
   its Wi-Fi link. No relay code; the control app reports its carrier and
   signal to the session so health shows "Wi-Fi via phone 2, carrier B".
   Built (SWIRL-43): phone 2's "Hotspot helper" service answers a UDP query on
   port 47043 (private IPv4 only); the live screen asks its Wi-Fi gateway every
   2 s. Phone-only health: ingest and dashboard do not get carriers yet. iOS
   cannot be phone 2 (no public carrier-name or signal-bars API).
   Phone 2 answers only clients it reaches through its hotspot: the kernel's
   route to the source must leave from a private address that is none of its own
   networks' (no interface listing: with it an S21+ on Android 15 never
   answered; cause unconfirmed). Wi-Fi Direct and USB tether clients also get an
   answer. Phone 2 without a carrier (no SIM or no service, e.g. Samsung Wi-Fi sharing) still answers, with an empty name: the row reads "Wi-Fi via phone 2", "no carrier".
2. **App relay (SWIRL-72, Android built; iOS local network later):** direct
   phone-to-phone over Wi-Fi Direct. The second phone runs "Relay mode" (a
   foreground service, Settings → Network; no control mode needed): it is the group
   owner (192.168.49.1) and advertises a `_swlrelay._udp` service. The camera
   phone finds it, connects (Android's own invitation prompt on the relay is
   the pairing; no QR, no backend) and adds one extra link, kind `relay`
   (link id 3), unbound, sending to the relay instead of the ingest. The
   camera phone keeps its normal Wi-Fi.
   - The relay forwards the protocol datagrams unchanged over a socket bound
     to its cellular network and sends the replies back. It never sees
     session keys: packets are sealed on the camera phone. No wire change;
     the ingest sees one more link from the relay's cellular address.
   - Not an open proxy: it accepts only the paired camera peer and sends only
     to the one ingest host:port the camera gives it.
   - A small local control exchange on the data port + 1 (not the protocol):
     the camera sends SETUP (ingest host and port) every second as keep-alive,
     the relay answers STATUS (cellular up, carrier, signal, bytes and packets
     each way). Forwarding stops after about 5 s without SETUP. The relay's
     STATUS shows on the camera phone's link health as the relay row's
     carrier line ("Relay via phone 2", same `LinkRadio` as SWIRL-43): both
     phones contribute per-link stats. Not sent to the ingest or dashboard yet.
   - Open for the phone test: an unbound socket to 192.168.49.1 under a VPN
     (Tailscale), and Wi-Fi plus Wi-Fi Direct on different channels.
3. **USB-C tether (dropped 2026-12-10, SWIRL-73):** the S24 kernel has no
   `rndis_host` driver, and Samsung phones tether over RNDIS only, so the S24
   makes no interface. USB-C Ethernet adapters still work as a link (SWIRL-35).

## 10. Multi-cam (dropped)

Dropped (SWIRL-74, SWIRL-75, SWIRL-76): one camera
phone per stream. Picture-in-picture (front and back camera of one phone in
one video) is mixed on the phone, see §3.3. The protocol's `feed_id` and
shared clock stay as they are.
