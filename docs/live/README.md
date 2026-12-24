<p align="center">
  <img src="../../.github/assets/banner-live.webp" alt="StreamWizard Live. IRL from your phone: Android app, ingest server and OBS plugin. In development." width="100%">
</p>

Stream outside with your phone, and keep the stream alive when your connection drops.

StreamWizard Live has three parts:

1. **The app** films and sends the video, over Wi-Fi and mobile data at the same time.
2. **The ingest server** receives it.
3. **The OBS plugin** shows it in OBS.

They talk to each other over our own protocol, written in Rust.

> [!NOTE]
> This is in development. The app is not in the Play Store yet, and there is no
> download of the plugin. Some server parts the design pages describe (live
> sessions, plugin login, receiving diagnostics) are not in `apps/rest-api` yet.

## Where to find things

| Part | Where | What |
|---|---|---|
| Android app | `mobile/android` | Kotlin and Compose. Camera, encoder, overlays, the live screen. |
| Phone side | `crates/{sender,phone-ffi}` | Bonding, bitrate control and the bridge to Kotlin. |
| Protocol | `crates/protocol` | The wire format, encryption and error correction. |
| Ingest | `crates/{ingest,srt,srtla}` | Receives phones (own protocol, SRT, SRTLA), sends to OBS. |
| OBS plugin | `plugins/obs`, `crates/{ffi,feed-client,plugin-auth}` | Shows a phone's feed as an OBS source. |
| Auto switcher | `crates/{switcher-core,switcher}` | Switches scenes when the connection drops. |
| Docker | `infra/docker` | Images, and the full stack on one PC (`full-stack/up.sh`). |

## Read next

- [architecture.md](architecture.md): index of the design, one file per topic.
- [dev/local-development.md](dev/local-development.md): phone, ingest and OBS on one PC.
- [dev/code-structure.md](dev/code-structure.md): how Rust and Kotlin files are split.
- [dev/build-pinning.md](dev/build-pinning.md): pinned versions and how to move them.

Some comments name a "research note" (for example `swirl-45-fec-scheme`). Those are
raw test logs and measurements that are not published; what came out of them is in the
architecture pages. `SWIRL-123` is a ticket number.

Licence: MIT, except the OBS plugins (`plugins/obs` and
`infra/obs-cloud-container/plugin`), which are GPL-2.0-or-later. See
[LICENSE](../../LICENSE) and [plugins/obs/NOTICE.md](../../plugins/obs/NOTICE.md).

## Development setup

The commands below are written for WSL2 (Ubuntu 24.04) on Windows; the build steps are
the same on plain Linux. WSL stays on its default NAT networking; see "Local development" in
`architecture/16-local-development.md` (§16) for how the phone, ingest and OBS reach each other.

### Prerequisites

- JDK 21 (Android Studio's bundled JBR works: `JAVA_HOME=$HOME/android-studio/jbr`)
- Android SDK in `~/Android/Sdk` with platforms 35/36, build-tools 36,
  platform-tools (adb) and NDK `27.2.12479018`
- CMake, a host C compiler (`gcc` or `clang`)
- The SRT library `crates/srt` links: `sudo apt-get install libsrt-openssl-dev`
- Docker Desktop on Windows (for phone tests against the ingest)

### Environment

In `~/.zshrc`:

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
```

`~/.zshenv` sources `~/.cargo/env` so `cargo` is on `PATH` in every shell.

### Rust

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # once
rustup default stable
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cargo install --locked cargo-ndk@4.1.2
```

Android ABIs map to Rust targets as follows (`cargo ndk -t <abi>`):

| ABI | Rust target | Use |
|---|---|---|
| `arm64-v8a` | `aarch64-linux-android` | S24 and most phones |
| `armeabi-v7a` | `armv7-linux-androideabi` | older 32-bit phones |
| `x86_64` | `x86_64-linux-android` | emulator |

Build a crate as an Android shared library:

```sh
cargo ndk -t arm64-v8a build --release
# -> target/aarch64-linux-android/release/lib<name>.so
```

### Phone (wireless adb)

Phone and PC must be on the same Wi-Fi. Wireless adb works on WSL NAT
because WSL connects out to the phone.

1. On the phone: Settings → Developer options → **Wireless debugging** → on.
2. Tap **Pair device with pairing code**. Note the IP, pairing port and code.
3. In WSL:

   ```sh
   adb pair <phone-ip>:<pairing-port> <code>
   adb connect <phone-ip>:<connect-port>   # port from the main Wireless debugging screen
   adb devices
   ```

Pairing is remembered. After a phone reboot or Wi-Fi change the connect port
changes: run `adb connect` again with the new port.

### Verify the toolchain

A throwaway crate with a `cdylib` and a small binary:

```sh
cargo ndk -t arm64-v8a build --release
file target/aarch64-linux-android/release/lib*.so    # ELF 64-bit ... ARM aarch64
adb push target/aarch64-linux-android/release/hello /data/local/tmp/
adb shell /data/local/tmp/hello                       # prints from the phone
```

## Build

Rust (repo root):

```sh
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo run -p ingest -- serve                 # without "serve" it only prints its version
cargo ndk -t arm64-v8a build -p phone-ffi    # Android shared library (libphone_ffi.so)
```

Android (`mobile/android`, needs `JAVA_HOME` and `ANDROID_HOME` set):

```sh
cd mobile/android
./gradlew assembleDebug testDebugUnitTest
./gradlew installDebug                  # installs on the connected phone
```

APK: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. You can also
open `mobile/android` in Android Studio.

Run on the PC first, without the phone. The emulator runs natively on
Windows (AVD `irl_pixel_36`: Pixel 7, Android 16, Play Store image, host
GPU), driven from WSL through Windows' `adb.exe`. It doesn't run inside WSL:
there it only gets SwiftShader software rendering, and Twitch's login rejects
that browser fingerprint as a bot ("Your browser is not currently
supported").

Windows needs the Windows Hypervisor Platform feature, and the Android SDK
(command-line tools, `platform-tools`, `emulator`,
`system-images;android-36;google_apis_playstore;x86_64`) in
`%LOCALAPPDATA%\Android\Sdk`. Code and builds stay in WSL:

```sh
scripts/android/emu.sh start      # boot the Windows emulator
scripts/android/emu.sh install    # build, install, adb reverse, launch
scripts/android/emu.sh adb logcat # any Windows adb command
```

WSL's own `adb` (wireless S24) and Windows `adb.exe` (emulator) are separate
servers; use the one for the device you want.

### Login (local Supabase)

The app signs in with Twitch through Supabase (OAuth with PKCE), like the web
app. Locally it uses this repo's Supabase stack:

1. `supabase start`. `supabase/config.toml` must list
   `com.streamwizard.irl://login-callback` in `additional_redirect_urls`.
2. `mobile/android/local.properties` (gitignored). The build and the tests
   fail without all three:

   ```properties
   swirl.supabaseUrl=http://localhost:54321
   swirl.supabaseKey=<publishable key from `supabase status`>
   swirl.restApiUrl=http://localhost:8080
   ```

   Never the secret/service key; the build refuses one. Leave
   `swirl.signInHost` out: the browser then comes back on the app's own scheme
   ([Sign-in link](../../mobile/android/README.md#sign-in-link)).
3. `adb reverse tcp:54321 tcp:54321` on the device (`emu.sh install` does it),
   because Twitch redirects to `http://localhost:54321/auth/v1/callback`.

### Stream session (SWIRL-46)

The "Stream session (debug)" screen on Home calls the local rest-api
(`POST /api/live/sessions`, `.../:session_id/end`), at the address in
`swirl.restApiUrl` (see the login steps above).

The rest-api runs in WSL on port 8080; the device reaches it through
`adb reverse tcp:8080 tcp:8080` (`scripts/android/emu.sh reverse` or
`install` sets up both 54321 and 8080). The session secret stays in memory and
is never shown or logged.

If `supabase start` fails with "ports are not available" on 5432x, Windows
WinNAT has reserved the port range: run `net stop winnat; net start winnat`
in an admin PowerShell.

### Camera test (SWIRL-16, SWIRL-17)

The "Camera test" screen on Home runs the camera and the hardware video
encoder plus the microphone and the AAC encoder: live preview (landscape),
Start/Stop recording, bitrate 2 / 6 / 10 Mbit/s, "Keyframe now", a mic level
meter (RMS and peak dBFS) and live stats: video encoder, codec and profile,
hardware or software, resolution, bitrate mode, measured fps and bitrate,
frames, last keyframe, timestamp check; audio encoder, sample rate and
channels, measured kbit/s and frames, the audio timestamp path
(`getTimestamp` BOOTTIME or the read-time fallback), audio clock drift in
ppm, input latency, the measured AAC encoder delay, and during a recording
the A/V start offset (first audio minus first video frame). It asks for the
camera and microphone permissions on first use. The camera is required; the
microphone is optional: without it the screen says so and records video
only. Leaving the screen or the app stops camera, microphone and encoders and
finishes the recording.

Only hardware encoders are used (HEVC, else H.264). Without one the screen
shows an error. Debug builds have an "Allow software encoder" switch (off by
default) for the emulator, which has only software encoders. Its output is
marked SOFTWARE and is not for streaming.

Each recording goes to app-private storage (not readable over USB,
SWIRL-511) and is deleted after 7 days; a debug build pulls it with
`run-as`, no root:

```
files/recordings/<yyyyMMdd-HHmmss>/
  video.hevc | video.h264   raw Annex B, exactly as the protocol sends it
                            (parameter sets before every keyframe)
  audio.aac                 the AAC access units with ADTS headers (the
                            protocol sends them raw); absent without mic
  video.mp4                 video + audio via MediaMuxer, for playback
  frames.csv                index,type,capture_ts_us,size_bytes; types key,
                            delta, config, audio, audio_config
```

Pull and inspect (phone: WSL `adb`; emulator: `scripts/android/emu.sh adb`,
which needs a Windows path as the target):

```sh
adb shell run-as com.streamwizard.irl ls files/recordings
mkdir rec && adb exec-out run-as com.streamwizard.irl tar -C files/recordings/<dir> -cf - . | tar -xf - -C rec
# emulator: the same through scripts/android/emu.sh adb

ffprobe -v error -show_entries stream=codec_name,profile,width,height,avg_frame_rate,has_b_frames,nb_frames \
  -of default=nw=1 rec/video.mp4
# frame types (no B-frames expected) and keyframe times
ffprobe -v error -select_streams v -show_frames -show_entries frame=pict_type -of csv=p=0 rec/video.hevc | sort | uniq -c
ffprobe -v error -select_streams v -show_frames -show_entries frame=key_frame,pts_time -of csv=p=0 rec/video.mp4 | grep '^1'
ffplay rec/video.mp4
# audio: AAC-LC, 48 kHz; start_time of the audio track = A/V start offset
ffprobe -v error -show_entries stream=codec_name,profile,sample_rate,channels,start_time,duration -of compact rec/video.mp4
ffprobe -v error -show_entries stream=codec_name,profile,sample_rate,channels,duration -of compact rec/audio.aac
```

`frames.csv` shows the keyframe and bitrate behaviour: `config` rows come
right before every `key` row with the same timestamp, and the frame sizes
follow bitrate changes. Logcat tags `SwirlPipeline`, `SwirlVideoEncoder`
and `SwirlCamera` list the device's encoders, the chosen one, and each
bitrate change and keyframe request with its capture-clock time, which can
be matched against `frames.csv`. `SwirlAudio` and `SwirlAacDelay` show the
microphone format, the AAC encoder, its measured delay and the audio
timestamp path.

### A/V sync test (SWIRL-17)

`scripts/av-sync/` checks that recorded audio stays in sync with video over a
long recording. Needs ffmpeg/ffprobe and python3 (stdlib only).

```sh
# Prove the analysis first: 0 ms on the source, +80.4 ms on an audio-delayed
# noisy copy, -300 ms/10 min drift on a resampled copy, 0 ms through the
# raw-streams path. Takes about a minute.
python3 -I scripts/av-sync/analyze.py --self-test

# The test video: 32 min, 1080p30, black; every second a 2-frame white flash
# and a 30 ms 1 kHz beep start on the same instant; a seconds counter.
scripts/av-sync/make-sync-video.sh /mnt/c/Users/<you>/Videos/swirl-sync.mp4
```

The 30-minute phone test:

1. Play `swirl-sync.mp4` full screen on the PC (VLC or Media Player) through
   wired or built-in speakers, not Bluetooth (its latency adds to the
   offset). Loud enough that the beep peaks well above the room noise on the
   phone's level meter.
2. Install the debug build on the phone (`adb install -r
   mobile/android/app/build/outputs/apk/debug/app-debug.apk`, or
   `SWIRL_DEVICE=<serial> scripts/android/emu.sh install`), open Camera test,
   allow camera and microphone. Put the phone on a stand 0.5–1 m from the
   screen, the screen filling most of the picture, phone on the charger.
3. Check the stats: audio RUNNING, 48000 Hz stereo, timestamps
   `getTimestamp (BOOTTIME)`, AAC delay measured. Start recording, wait at
   least 30 minutes, stop recording. Note the drift (ppm), rejected anchors
   and steps from the screen.
4. Pull and analyze:

   ```sh
   mkdir rec && adb exec-out run-as com.streamwizard.irl tar -C files/recordings/<dir> -cf - . | tar -xf - -C rec
   python3 -I scripts/av-sync/analyze.py rec --pairs-csv rec/pairs.csv --json rec/sync.json
   python3 -I scripts/av-sync/analyze.py --raw rec   # the protocol streams + frames.csv
   ```

The report gives the offset audio − video (positive: audio late) at start,
middle and end, mean, stdev, min/max and the drift per 10 minutes. It passes
when every pair is within ±45 ms and the drift is at most 2 ms per 10 min
(`--max-offset-ms`, `--max-drift`). The PC's own playback offset (display vs
speaker latency) is part of the mean, not of the drift. Flash onsets have
about one camera frame of uncertainty per pair (the analysis interpolates
partly lit frames); beep onsets about 0.5 ms.

## Acknowledgements

- [BELABOX](https://github.com/BELABOX/srtla) designed SRTLA, the bonding
  protocol that IRL Pro, Moblin and BELABOX senders use. The ingest's
  SRTLA receiver (`crates/srtla`) is our own implementation of that
  protocol; thanks to the BELABOX project for creating it and keeping it
  open.
- [SRT](https://github.com/Haivision/srt) by Haivision and the SRT
  Alliance carries every SRT and SRTLA stream into the ingest and out to
  OBS. The ingest uses the system libsrt (MPL-2.0) through our own small
  bindings (`crates/srt`); thanks to Haivision for open-sourcing it.
- [OBS Studio](https://github.com/obsproject/obs-studio) and
  [obs-websocket](https://github.com/obsproject/obs-websocket): the
  StreamWizard OBS plugin runs inside OBS and builds on their APIs
  (vendored headers and licences in `plugins/obs/NOTICE.md`).
- [Moblin](https://github.com/eerimoq/moblin) (MIT): its open SRTLA sender
  code was one of the sources for our SRTLA receiver.
- [RNNoise](https://github.com/xiph/rnnoise) by Xiph.Org and Jean-Marc
  Valin, through the Rust port
  [nnnoiseless](https://github.com/jneem/nnnoiseless): the noise filter on
  the phone's microphone (`crates/phone-ffi`).
