## 3. Mobile app

### 3.1 Platforms

- **Android first:** Kotlin + Jetpack Compose, Camera2, MediaCodec (hardware encoders only).
- **iOS later:** Swift + SwiftUI, AVFoundation, VideoToolbox.
- Both link the same Rust protocol core (`crates/protocol` +
  `crates/sender`) through `crates/phone-ffi`: JNI via `cargo-ndk` on
  Android, a static library with a C ABI on iOS. The OBS plugin has its
  own C ABI in `crates/ffi`, which contains no phone code (SWIRL-153).
- iOS **control mode** needs no Rust core (API + ws-server only), so it can
  ship long before iOS camera mode.

### 3.2 Modes

One app, a role per device. Devices join the same stream session (account
login). All state comes from the server, so every device shows the same
picture.

| | Camera mode | Control mode |
|---|---|---|
| Capture, encode, bonding | yes | no |
| Scene buttons, privacy button | compact, for emergencies | full |
| Chat, alerts | optional | yes |
| Health / stats | compact | detailed per link |
| OBS output preview | no (saves data and heat) | yes |

Camera mode is built for heat and battery: the screen can be dimmed or off
while streaming continues.

**Destinations (SWIRL-388).** A stream goes to a destination. Today there is
one, StreamWizard (our ingest); other SRT/SRTLA servers come later (§14).
Settings that will differ per server are stored per destination, under
`dest.<id>.<name>` keys in the `stream_settings` file (`settings/Destination.kt`):
stream delay (SWIRL-374), max video bitrate and codec. Later encoder fields
(rate mode, keyframe interval) go there too; audio rate/channels move there
from `swirl_audio_settings` when they become per server. Resolution,
frame rate, region, link limits, camera and audio settings stay global. Older
builds stored the three as global keys; the app moves them to StreamWizard
once, on the first load, keeping every value. No UI for destinations yet.

### 3.3 Sources

The pipeline takes a `Source`, not "the camera". The only source is the
phone's own camera. External cameras (USB UVC, and a GoPro/DJI pushing
RTMP/SRT to the phone for passthrough) were dropped (SWIRL-77, SWIRL-78).

Android (SWIRL-16, package `com.streamwizard.irl.media`):

- A raw source implements `VideoSource` (`start(encoder: Surface?,
  preview: Surface?)`, `attachPreview(surface)`, `detachPreview()`,
  `stop()`) and renders straight into surfaces: the encoder's input surface
  and an optional preview, zero copy. The preview can come and go while the
  encoder keeps running (SWIRL-98, §3.4 "Background streaming"). The phone
  camera is `Camera2VideoSource` (Camera2 directly, not CameraX: one capture
  session, `TEMPLATE_RECORD`). The encoder's frames go through a GL stage
  (`media/gl/GlRotateStage`, SWIRL-113): the source gets a SurfaceTexture's
  surface, and one EGL thread draws each frame onto the encoder's input
  surface, keeping the camera timestamp (`eglPresentationTimeANDROID`). The
  preview stays direct from the camera, except while the stage has a second
  input: then the stage draws the preview too, so the phone shows what
  viewers get (picture-in-picture SWIRL-347, web overlay SWIRL-358). The
  privacy cover and the starting-soon card are drawn there too
  (`media/gl/StreamCover`, §7.2). A web overlay with
  "send with stream" on is such a layer (§8).
- A passthrough source implements `EncodedVideoSource` and pushes
  `EncodedFrame`s straight to the sinks, skipping the encoder.
- Encoded frames (`EncodedFrame`: type KEY/DELTA/CONFIG, codec,
  `captureTsUs`, bytes in a read-only direct `ByteBuffer`) go to
  `EncodedFrameSink`s: stats, the local recorder and the Rust/JNI
  protocol sink (`net/ProtocolSink`, SWIRL-18).
- Camera settings: the start camera (below; default the back main camera);
  1920×1080 if offered, else the largest 16:9 size up to 1080p (the emulator
  gets 1280×720); AE target fps range [30,30] if offered, else the range
  ending at 30 with the highest floor, else the nearest mode (a range
  containing 30, else the closest upper bound by ratio, ties to the faster);
  continuous-video AF when that camera lists it, chosen again for every
  camera. The 60 fps choice (Settings, Video) is offered only when the
  start camera advertises the fixed range [60,60] in
  `CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES` (SWIRL-302,
  `CameraCapabilities.hasFixed60Fps`; a range that only reaches 60, such
  as [15,60], lets AE drop the rate, so it does not count), and hidden
  otherwise; no vendor tags. 60 fps itself stays switched off until the
  plugin keeps up (SWIRL-315).
- **Stabilisation and noise reduction (SWIRL-112, `CameraProcessing.kt`).**
  Streamer settings, saved in `swirl_camera`: electronic stabilisation
  on/off (default on), optical stabilisation on/off (default on; hidden when
  the lens does not list `LENS_OPTICAL_STABILIZATION_MODE_ON`), noise
  reduction camera default / off / fast / high quality (default: key not
  set). Modes come only from the camera's advertised lists: EIS on =
  `PREVIEW_STABILIZATION` when listed (API 33+), else `ON`, else `OFF`; a
  noise-reduction wish falls back HQ↔fast, never to off. EIS is a session
  key and on the S24 changes the gralloc buffer format (see the switch note
  below), so it is latched per encoder (`EisLatch`): a change applies at the
  next stream start or encoder-restarting switch. OIS and noise reduction
  change live by repeating request. The log prints each camera's session
  keys and the applied modes ("capturing …"). Super Steady stays in
  Samsung's camera app and is not offered.
  Capture delay, stabilisation on vs off (S24 Ultra back camera, 1080p30,
  glass-to-glass method of §16): EIS off: _to be measured_; EIS on
  (`PREVIEW_STABILIZATION`): _to be measured_.
  Orientation (SWIRL-113): camera screens use sensor landscape (both
  directions, no portrait). Frames come in sensor orientation, upright in one
  landscape direction; in the other the GL stage turns them 180°
  (`streamRotationDegrees`, a rotation, so the front stream stays
  unmirrored). Setting "Lock orientation" off: follows the phone live; on: the
  UI and stream keep the side they had at stream/recording start. A
  background stream keeps the last rotation.
- **Lenses and camera switch (SWIRL-107, `media/camera/`).** `CameraInventory`
  reads every id in `getCameraIdList` and the physical sub-cameras of
  logical multi-cameras and logs them (`SwirlCamera`); `buildLenses` turns
  them into lenses per facing. The main camera of a facing is its first id.
  The same read runs the capability probe (SWIRL-300, `CameraProbe.kt`):
  model, Android version and firmware build (`Build.DISPLAY`,
  `INCREMENTAL`, security patch), then per camera id and per physical id
  the hardware level, AE fps ranges, EIS and OIS modes, dynamic range
  profiles, zoom ratio range and stream use cases, one line each under the
  log tag `SwirlCameraProbe` and on the Camera test screen. Samsung changes
  lens access and stabilisation between firmware updates, so this is read
  per phone and firmware instead of assumed; a phone's result is saved as
  research note `camera-probe/<model>-<firmware>.txt`.
  On a logical camera with `CONTROL_ZOOM_RATIO_RANGE` (API 30+), physical
  sub-cameras become lenses on the same id through the zoom ratio (35 mm
  equivalent focal length relative to the main: below 0.85× ultra-wide at the
  range's lower bound, above 1.4× tele at the nominal factor, e.g. 2.9 → 3),
  so the phone changes lens itself. Lenses exposed only as their own id
  (older phones) reopen the camera; a second wide id (macro, depth) is not
  offered. A phone with one camera gets one lens and no flip. Switching
  while live keeps the stream, the session, audio and the mute:
  - same id (lens of a logical camera): a new repeating request with the
    zoom ratio, no session restart; the encoder keeps running;
  - another id at the encoder's size, with the GL stage running (SWIRL-293,
    `keepsEncoder`): the encoder keeps running and only the camera changes.
    The old camera stops, the GL stage gets a new SurfaceTexture input
    turned for the new camera (`GlRotateStage.newInput`; queued frames of
    the old input are dropped), and the new camera's first exposure asks
    for a keyframe. No new parameter sets, no rate control restart, and a
    recording goes on. The encoder only ever sees the stage's own RGBA
    buffers, so the vendor-format problem below cannot reach it. Below API
    33 this needs both cameras on the same timestamp source (the pts clock
    stays the one detected at the encoder's start). The first frames of
    every new input that are black (three rows read back before the swap,
    every R, G and B under 20; at most 10 frames) are dropped: a camera's
    first frames can be black, which showed as 1–3 black frames in OBS at
    a flip. Otherwise (no GL stage, another size):
  - another id: camera and video encoder restart for the new camera (a new
    MediaCodec and input surface; `SwitchAction.Reopen` with `newEncoder`,
    `recreatesEncoder`), at the encoder's size or, for a camera without it,
    the camera's nearest size (the screen then says so). The new encoder
    starts at the current bitrate target under the streamer's maximum
    (`VideoBitrateTarget`) and opens with CONFIG + keyframe; a recording
    stops. A hardware encoder is never fed a second camera's buffers: on the
    S24 Ultra the back camera (stabilization on) and the front camera (off)
    deliver gralloc buffers of different vendor formats (`QC2Comp` logs
    `format inp:0x7FA30C04 buf:0x7FA30C06`), and `c2.qti.hevc.encoder` keeps
    the format of the first buffer it saw. Until 2026-11-23 the switch opened
    the new camera on the running encoder's surface: the camera the stream
    started on was fine and the other one was encoded as green noise (once
    the encoder also went into its error state), while the app's counters,
    the watchdog and the lost-frame counts saw nothing. The restart costs an
    estimated 150 to 350 ms more than the reopen (about 460 ms to the first
    exposure on the S24; to be measured). Without an encoder (preview only)
    the device is closed and the new one opened on the same preview surface,
    and its first exposure requests a keyframe (`SwitchKeyframeTrigger`).
  The switch time ("camera switch: first frame of the new camera after N
  ms") runs from the request to the new encoder's first encoded picture
  after the timestamp guard (to the first exposure when the encoder is
  kept, or without an encoder).
  Video capture timestamps stay strictly increasing (`VideoTimestampGuard`:
  a picture not after the previous one is dropped with the deltas up to the
  next keyframe, which is requested). The camera keeps the BOOTTIME base
  (`TIMESTAMP_BASE_REALTIME`) per session; each new encoder detects its pts
  clock again, as after a watchdog restart, and the guard of the run stays.
  Flip (button, double-tap on the preview) goes to the other side's
  last lens. The start camera is a saved setting (`swirl_camera`
  SharedPreferences: lens key `facing/kind/factor`, resolved to the nearest
  lens of that kind, else that side's main, else the back main).
- **Picture-in-picture (SWIRL-347, `PipelinePip.kt`, `media/camera/Pip*.kt`).**
  Back and front camera at once, mixed on the phone into one video: one
  encoder, no protocol, ingest or OBS change. It is not multi-cam (§10).
  - When it can run: the phone lists a back + front pair in
    `CameraManager.getConcurrentCameraIds` (API 30+; `PipAvailability.read`
    takes the first back camera and a front camera that share a pair), and
    the stream is at most 30 fps and 1080p (`pipFormatReason`: two cameras
    together are only guaranteed there). S24 Ultra and S21+: pairs 0+1 and
    0+3, 1920×1440 per camera, both on the REALTIME clock
    (research note `camera-probe`). Otherwise Settings shows the row greyed
    with the reason; the live rail has no PiP button without a pair and a
    greyed one when the format rules it out.
  - Pipeline: the pair's back camera is the main camera and drives the
    timing (its frames are the stream's frames, its timestamps the pts).
    The front camera (`PipCamera`, 720p, the stream's rate) feeds a second
    SurfaceTexture input of the GL stage (`GlPipInput`), latched as soon as
    a frame comes; every main frame draws its newest picture
    (`GlRotateStage.compose`, `pipDraw`). Order: the small camera opens, the
    main camera opens, the small session is configured, then the main one.
    PiP needs the GL stage. No lens switch while it is on: the other lenses
    are in no pair.
  - Capture set-up (`CaptureStyle.PIP`): PREVIEW template, no stream use
    case, no surface sharing, no session parameters, no stabilisation or
    noise reduction. With the normal set-up (RECORD template, `VIDEO_RECORD`
    use case, EIS) the S24 Ultra's camera provider aborted and took both
    cameras down (`ABORTING Stream Assignment for TARGET_BUFFER_VIDEO, No
    match for: 0x40`). So a PiP stream is not stabilised. Without PiP
    nothing changes (`CaptureStyle.NORMAL`).
  - Preview: the camera has no preview output with PiP; the stage draws
    the mixed picture, as streamed, onto the preview surface
    (`GlPreviewOutput`, `PipelinePip.routePreview`). Tap-to-focus on it
    aims at the back camera.
  - Layout (`PipLayout`): corner (four), size (25, 33 or 40 % of the width),
    a 3 % margin, and which camera is big. Swap, corner and size only
    replace the layout (one immutable value, read once per frame) and never
    touch a camera. While the small camera runs, the switch button, a double
    tap and a tap on the small picture swap the two; in every other state
    they flip the camera as without PiP. Saved in `swirl_camera`.
  - On and off while live: the main camera is reopened through the stage on
    the same encoder (0.55–0.9 s main-camera gap on the S24); off brings it
    back to the normal set-up.
  - Without the reopen (SWIRL-357 spike, S24 Ultra, debug switch `pip_try`,
    `PipelineVideoPipTry.kt`). The front camera can open, be configured and
    close while the main camera streams in the plain PiP set-up: main gap
    35–48 ms (one frame) over 26 toggles at 1× and 10×, no provider abort.
    The "open all cameras before any session" order is not needed on this
    phone. Swapping only the main session (normal set-up to PiP and back,
    device kept open) is no faster than the reopen: 0.57–0.76 s. So a
    freeze-free toggle (SWIRL-356) needs a run that already has the PiP
    set-up and the GL stage when PiP may come on ("armed": the PiP set-up's
    cost, no stabilisation and no GL bypass, for the whole stream); an
    unarmed run keeps the reopen. A bypassed run's first PiP on also needs a
    video restart to bring the stage. Not yet run on the S21+.
  - Heat (SWIRL-124, SWIRL-350, `pipHeat`): at CRITICAL PiP goes off, with a
    note in the heat banner. The streamer turns it on again after cooling.
  - Failures. The small camera fails, its GL input fails, or it sends no
    frame for 1 s (5 s before its first picture; `pipInputStale`): PiP goes
    off for the run and the main camera reopens alone on the same encoder.
    The main camera or the encoder fails while two cameras ran, or within
    10 s after the small camera was dropped: PiP goes off and the main
    camera is recovered alone (`recoverWithoutPip`: a check after 300 ms,
    then every 1.5 s, at most three reopens and six checks; the watchdog's
    own restart is left out meanwhile). The saved switch stays.
  - Not yet run on a phone: PiP off at CRITICAL, a GL preview failure, a phone
    without a pair, and the 60 fps / 4K refusal.
- **Zoom (SWIRL-108, `CameraZoom.kt`):** `CONTROL_ZOOM_RATIO` over the
  camera's `CONTROL_ZOOM_RATIO_RANGE` (API 30+; on a logical camera the
  phone changes lens by itself, and the lens button of the lens the zoom is
  on lights up), else a centred `SCALER_CROP_REGION` from 1× to
  `SCALER_AVAILABLE_MAX_DIGITAL_ZOOM`, else none. A zoom change is a new
  repeating request (coalesced to the newest value on the camera thread),
  never a session restart. Pinch multiplies the zoom by the gesture's scale;
  the volume keys (a saved option, off by default; only while a camera
  screen is in front) step ×1.2 per press and ×1.04 per key repeat, and stop
  at 1× when crossing it. The factor is shown on the preview. A flip resets
  the zoom to the new lens's own (1× for a main camera) unless "keep zoom on
  flip" (saved) is on, which keeps the factor within the new camera's range;
  a lens button always sets its lens's zoom.
- **Mirror:** the stream is never mirrored (`MIRROR_MODE_NONE` on the
  encoder output on API 33+; below that MediaCodec is not mirrored). The
  front preview is mirrored by default (a setting): a GL stage always
  draws the preview (SWIRL-403) and mirrors the front picture per frame,
  so changing it rebuilds nothing while an encoder runs; only a camera
  without an encoder (no encoder fits) writes the preview itself and
  rebuilds its session (a short gap); an unmirrored front preview there
  (`MIRROR_MODE_NONE`, sensor 90/270) comes out turned 180° and the
  TextureView preview turns it back (`previewUpsideDown`, SWIRL-107).

