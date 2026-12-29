# StreamWizard Live OBS plugin

OBS plugin `streamwizard-live` (architecture §11): a thin C shim over the
Rust core in `crates/ffi`. It registers the **StreamWizard** source
(`streamwizard_source`) with a feed picker (SWIRL-229; an "Output key"
property for development), keeps one plugin
connection to the ingest per OBS process (SWIRL-26; credentials from a
dev `dev-connection.json`, else since SWIRL-223 a plugin session from
the rest-api, see [Session exchange](#session-exchange-swirl-223)), and
shows each source's feed state (live, offline, unknown key, connecting,
connection lost, token refused). Since SWIRL-27 each
source decodes its feed with OBS's own FFmpeg (libavcodec + libavutil;
hardware decode with D3D11VA on Windows and NVDEC on Linux; libswresample to resample the
audio onto its stamps, SWIRL-175) and outputs video and audio to OBS; see [Decoding](#decoding-swirl-27).

Linux first (the cloud OBS image), built with CMake. Windows dev builds
are cross-compiled from WSL with MinGW-w64 by a script (SWIRL-100), not
CMake. There is no macOS build (see the support matrix).

## Supported OBS versions and systems (SWIRL-248)

The plugin runs **only in our cloud OBS**; it is not installed on a
streamer's own PC (SWIRL-147). The facts behind this section are in
research note `swirl-248-obs-support-matrix`.

**Supported** (one row):

| System | OBS | FFmpeg | Hardware decode | Built with | Tested with |
|---|---|---|---|---|---|
| Linux x64, Ubuntu 24.04 (the cloud image) | 32.2, from `ppa:obsproject/obs-studio` | Ubuntu's 6.1 (`libavcodec.so.60`) | NVDEC (CUDA), only with **Decoder** on `Hardware (GPU)`; `Auto` is software | Docker `builder` stage (CMake) | ctest, `load-test.sh`, the rig OBS |

**Developer test only, not supported:** Windows 10/11 x64 with the
portable test OBS (33.0.3; D3D11VA with software fallback), built by
`windows-cross-build.sh` against the headers of that same OBS. It is
where the A/V sync, latency and phone measurements are made.
`OBS_VERSION=32.1.1` selects the earlier test OBS, which the measurements
up to 2026-11-26 were made on. Nobody outside the project gets this DLL,
so there is no promise about which Windows OBS versions it loads in.

Not supported: macOS, Windows on ARM, Linux outside the cloud image
(Flatpak, other distributions, Ubuntu 26.04 with OBS 33).

**What ties a build to an OBS version:**

- The libobs line (major.minor) it was built against. libobs refuses a
  plugin built against a newer line than the one running
  (`Module '...' compiled with newer libobs` in the OBS log). A plugin
  built against an older line loads.
- The FFmpeg major versions. The module imports OBS's FFmpeg by name
  (`libavcodec.so.60`, `avcodec-62.dll`). With another major the module
  does not load at all, and the OBS log says so (`os_dlopen(...)` /
  `LoadLibrary failed`), not the plugin.

**Which OBS version, and for how long:**

- Exactly the OBS line the cloud image runs: 32.2 now, in
  [`SUPPORTED_OBS`](SUPPORTED_OBS). Image builds check it (SWIRL-249, see
  below), so an OBS update cannot arrive without a plugin built and tested
  for it.
- OBS 33 no longer supports Ubuntu 24.04 or FFmpeg 6, so the PPA for 24.04
  stays at 32.2. Moving the image to Ubuntu 26.04 and OBS 33 is its own
  ticket: build the plugin for that line, test it, then move the image.
- The Windows test OBS follows whatever the measurements need. A new
  version there is a developer choice, not a support promise.

**Build-time check (SWIRL-249):** the line is in
[`SUPPORTED_OBS`](SUPPORTED_OBS). The plugin Dockerfile (`builder`, `test`
and `rig` stages) and `build-artefact.sh` read it and fail when the
installed `obs-studio` is another line. The cloud image
(`infra/obs-cloud-container/Dockerfile`) has the same check
with its own build arg `SUPPORTED_OBS`, kept equal to the file; if the two
drift apart, `build-artefact.sh` refuses the image. No apt pin: the PPA
keeps only its newest `obs-studio`, so `obs-studio=<version>` stops
resolving. A failing build says:

```
error: obs-studio 33.0.0-0obsproject1~noble is not the supported OBS 32.2 (...)
```

**Load-time check (SWIRL-250, not built yet):** in `obs_module_load()` the
plugin compares the running OBS line with the line it was built against
and the newest line it was tested on. A newer, untested line of the same
major: it loads and logs one warning. A newer major: it logs one error and
does not load. It also compares the major versions of the running
libavcodec, libavutil and libswresample with the ones it was built with,
and does not load on a mismatch. In the cloud this guards against an image
whose OBS moved without the plugin.

**State on 2026-11-26** (SWIRL-252 notes the run for the supported row):

- Linux, OBS 32.2.0: built and load-tested (2026-11-21).
- Windows test OBS 33.0.3: load test, idle plugin test and A/V sync test
  pass. A phone stream and the latency test are still to do.

### Moving to a new OBS version

Plugin and cloud image move together. While one has the new line and the
other the old, `build-artefact.sh` refuses the image and
`infra/docker/full-stack/up.sh` fails for every session.

1. On a branch, build a cloud image with the new OBS in
   `infra/obs-cloud-container` (a new Ubuntu base too, if the line needs one):
   `docker build --build-arg SUPPORTED_OBS=<new> -t obs-cloud-container:obs<new> .`
2. On the same branch, set [`SUPPORTED_OBS`](SUPPORTED_OBS) to
   the new line and build the plugin inside that image:
   `scripts/obs-plugin/build-artefact.sh --obs-image obs-cloud-container:obs<new>`
   (`SWIRL_CTEST=all` for the full ctest).
3. The `test` stage (load test, stats test, rig) and the builder's default
   `OBS_BASE` install OBS from `ubuntu:24.04` and its PPA. If that PPA has
   no build of the new line (OBS 33 needs Ubuntu 26.04), move both to a
   base that has it on the same branch. Then run
   `scripts/obs-plugin/load-test.sh`.
4. Test on the full stack with the new image and a phone: stream,
   decode, stats, hold on a dropped feed. Update the table and "State" above.
5. Raise `ARG SUPPORTED_OBS` in the image's Dockerfile in the same PR (CI
   checks that the two are equal).

Plugin folders: OBS 33 added new third-party plugin folders
(`/usr/<libdir>/obs-modules/plugins/<Plugin>.so`, data in
`/usr/share/obs/obs-modules/plugins/<Plugin>`). The old `obs-plugins`
folders that `CMakeLists.txt` and the cloud image's `entrypoint.sh` use
still load in OBS 33 (marked "Legacy") and stop loading in OBS 34. A move
to OBS 34 or later must switch both to the new folders; details in
research note `swirl-248-obs-support-matrix`,
"OBS 33 and where plugins are installed" (SWIRL-259 closed as not needed
while the image runs 32.2).

Patch releases of the same line (32.2.0 to 32.2.1) pass the check with no
change; run the load test on the new image anyway.

## Licence (SWIRL-153)

The plugin is licensed under the GNU General Public License, version 2 or
(at your option) any later version (`GPL-2.0-or-later`): full text in
[`LICENSE`](LICENSE), notice in [`NOTICE.md`](NOTICE.md). It links OBS
Studio's libobs (GPL-2.0-or-later) and OBS's FFmpeg (libavcodec,
libavutil, libswresample; OBS 33.0.3 (and 32.1.1) on Windows ships a GPL-3.0-or-later build, Ubuntu
24.04's is GPL-2.0-or-later; details and the statically linked Rust crates
in `NOTICE.md`). The module description in OBS says so too
(`PluginDescription` in `data/locale/en-US.ini`).

The plugin's source is this directory plus the Rust crates linked into
it: `crates/ffi`, `crates/feed-client`, `crates/plugin-auth` (SWIRL-223)
and `crates/protocol`. This directory is GPL-2.0-or-later, the crates are
MIT. Source files here have an `SPDX-License-Identifier` line.
Nothing of the phone side is linked in: `crates/sender` and the Android
JNI bridge (`crates/phone-ffi`) stay out of `crates/ffi`, and the Windows
cross build fails if their crates or symbols show up in the core. The
Linux builds (Docker `builder` stage, CMake) run
`tools/core-gates.sh` first (SWIRL-223): it fails on any other workspace
crate in the core, on a crate licence that is not on its allow list, and
on `aws-lc`, OpenSSL, `tokio` or `jni` crates. The
rest of the repository is MIT (root `LICENSE`).

The plugin binary runs in StreamWizard's cloud OBS and is not offered for
download. Its complete source is in this repository (`NOTICE.md` lists the
directories).

The Windows layouts ship `streamwizard-live-LICENSE.txt` and
`streamwizard-live-NOTICE.md` next to the DLL (prefixed: a portable OBS's
`obs-plugins/64bit/` is shared by every plugin). The Linux CMake install
puts `LICENSE` and `NOTICE.md` into `<datadir>/doc/streamwizard-live/`.

## Layout

```
plugins/obs/
├─ LICENSE                 GPL-2.0 text (the plugin is GPL-2.0-or-later)
├─ NOTICE.md               licence notice: source, linked libraries and crates
├─ CMakeLists.txt          out-of-tree build: find_package(libobs) + the Rust staticlib
├─ src/plugin-main.c       module entry points, source registration, log routing
├─ src/swirl-conn.[ch]     pure helpers: source status, restart backoff (SWIRL-130)
├─ src/swirl-decode.[ch]   per-source decode pipeline: queue + decode thread (FFmpeg)
├─ src/swirl-media.[ch]    pure helpers: codec detection, FFmpeg -> OBS format mapping
├─ src/swirl-resample.[ch] audio output timeline and resampler (SWIRL-175)
├─ src/swirl-feeds.[ch]    feed picker in the source properties (SWIRL-229)
├─ src/swirl-stats.[ch]    OBS stats over obs-websocket (SWIRL-236)
├─ src/swirl-trace.[ch]    per-frame timing trace (SWIRL-194)
├─ src/swirl-thread.h      mutex/condvar/thread (SRWLOCK + CreateThread on Windows)
├─ tests/                  ctest: media, conn, feeds, stats and decode tests; obs_audio_model.c
├─ data/locale/en-US.ini   display strings
├─ tools/                  core-gates.sh (dependency and licence checks), core-gates-test.sh, make-icons.py,
│                          presentation-model.py and plugin-presentation-model.py (A/V timing models)
└─ docker/
   ├─ Dockerfile           builder (PPA obs-studio for the libobs headers + Rust) and test (PPA obs-studio + Xvfb) stages
   ├─ Dockerfile.dockerignore
   └─ test/                run.sh (in-container test), load_test.py (obs-websocket client), config/
windows/test/
├─ load_test.ps1           obs-websocket client for the Windows load test (PowerShell 5.1)
├─ plugin_test.ps1         creates the three sources of the Windows plugin test
└─ obs_process.ps1         starts/stops the portable test OBS by PID + path
scripts/obs-plugin/
├─ load-test.sh               Linux: builds the test image and runs it once
├─ windows-cross-build.sh     Windows: MinGW-w64 cross build in WSL
├─ windows-portable-obs.sh    Windows: portable test OBS 33.0.3 (setup/install/reset-config)
├─ windows-load-test.sh       Windows: load test in that portable OBS
├─ windows-plugin-test.sh     Windows: plugin connection test (idle, or --live)
├─ build-artefact.sh          the plugin package for the cloud image
├─ stats-test.sh              stats test in a headless OBS; stats-compare.sh compares with the old plugin
├─ rig-exchange-test.sh       session exchange in a rig; rig-feed-picker-test.sh: the feed picker
├─ plugin-test-stack.sh       the plugin test ingest (Docker, UDP 7001/7100) + dev sessions
└─ windows-common.sh          shared paths and helpers (sourced)
infra/docker/plugin-test/           the stack's Compose file; .secrets/ (git-ignored)
```

The Rust side is the C API in `crates/ffi/src/c_api.rs`, declared in
`crates/ffi/include/swirl_core.h`: `swirl_protocol_version`,
`swirl_core_version`, `swirl_set_log_callback` and the plugin client
(`swirl_client_*`, see `crates/ffi/README.md`). On load the plugin points
the log callback at `blog()` (levels are OBS's `LOG_*` values), and clears
it on unload. Module, version and protocol show up in the OBS log as:

```
[streamwizard-live] loaded: plugin 0.1.0, core 0.1.0, protocol 1, libavcodec 61.19.101, libavutil 59.39.100, hardware decoder D3D11VA
```

The version is the workspace version from the root `Cargo.toml`.

## `libffi.a` is not libffi

The Rust staticlib is named after the crate: `libffi.a`. The system
libffi has the same name, so `-lffi` would link the wrong library. The CMake
file links it by full path (an imported target), never as `-lffi`. Do the
same anywhere else. The module also links with `--exclude-libs,ALL`, so it
exports only the `obs_module_*` entry points and none of the Rust symbols.

## Build

### Docker (same OBS as the cloud image)

The `builder` stage uses Ubuntu 24.04 with the `obs-studio` package of
`ppa:obsproject/obs-studio` (it carries the libobs headers, `libobs.so`
and the CMake package), and the Rust channel from `rust-toolchain.toml`
(minimal profile, host target only). The PPA has no `libobs-dev`: on
Ubuntu 24.04 that name installs Ubuntu's own libobs 30.0.2, which is what
the builder used until SWIRL-260. The build fails if the headers are not
the PPA's, or if the custom source icon is not compiled in. The build
context is the repository root:

```
docker build -f plugins/obs/docker/Dockerfile --target builder -t swl-obs-plugin-build:local .
```

Output in the image: `/out/install/usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so`
and, under `/out/install/usr/share/obs/obs-plugins/streamwizard-live/`,
`locale/en-US.ini` and `icons/streamwizard-{dark,light}.png`.
`Dockerfile.dockerignore` replaces the root `.dockerignore` (which leaves
out `apps/`); this needs BuildKit, the default builder in Docker Desktop.

The PPA's OBS version floats, as it does for the cloud image. The build
fails when it is not the line in [`SUPPORTED_OBS`](SUPPORTED_OBS)
(SWIRL-249).

### Artefact for the cloud image (SWIRL-239)

```
scripts/obs-plugin/build-artefact.sh --obs-image ghcr.io/streamwizard/obs-cloud-container:latest
```

Builds the plugin inside the given cloud OBS image (build arg `OBS_BASE`
of the `builder` stage), so its headers are the OBS that loads it, also
after the PPA has moved on. Fails before building when the image's OBS is
not the supported line ([`SUPPORTED_OBS`](SUPPORTED_OBS), the table above).
Runs ctest without the two wall-clock decode tests (`SWIRL_CTEST`,
default `no-realtime`; `all` runs them too). A local-only image (such as
the full stack's `obs-cloud-container-local:selkies`) needs the default
`docker` buildx driver: a `docker-container` builder looks for it in the
registry. Writes
`dist/obs-plugin/streamwizard-live-<plugin>-obs<obs>-linux-x86_64.tar.gz`
(`--out` to change): OBS's per-user plugin layout
`streamwizard-live/bin/64bit/streamwizard-live.so` and
`streamwizard-live/data/`, plus `streamwizard-live/BUILD-INFO` with the
plugin version, the full OBS package version, the image and its ID and
the git commit. `infra/docker/full-stack/up.sh` installs the cloud OBS plugin
with it. When CI exists (SWIRL-131) this script is the job.

### Locally (Linux with the PPA's OBS)

Needs `obs-studio` from the OBS PPA (it has the libobs headers; the PPA
has no `libobs-dev`) and `libsimde-dev`, CMake 3.22+, Ninja or Make, and
cargo:

```
cmake -S plugins/obs -B plugins/obs/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr
cmake --build plugins/obs/build
sudo cmake --install plugins/obs/build --strip
```

CMake runs `cargo rustc --locked --release -p ffi --crate-type staticlib`
with its own target dir under the build dir. To use a prebuilt core
instead, pass `-DSWIRL_CORE_LIB=/path/to/libffi.a`.

Install layout (PPA OBS): the module goes to
`/usr/lib/x86_64-linux-gnu/obs-plugins/streamwizard-live.so`, its data to
`/usr/share/obs/obs-plugins/streamwizard-live/`. libobs finds the data dir
by module name; without it the locale does not load.

## Load test

```
scripts/obs-plugin/load-test.sh
```

Builds the `test` stage and runs it once: a new container with a unique
name, `--rm`, `--network none`, no published ports. Inside it, `run.sh`:

1. seeds a fresh OBS config: `user.ini` with `FirstRun=true` (no
   auto-configuration wizard) and obs-websocket on 127.0.0.1:4455 without
   auth (container loopback only);
2. starts Xvfb and `obs --multi --verbose --disable-missing-files-check`
   with Mesa software GL (`LIBGL_ALWAYS_SOFTWARE=1`);
3. runs `load_test.py`: `GetVersion` (prints the OBS version),
   `GetInputKindList` contains `streamwizard_source`, `CreateInput` in the
   current scene, `GetInputSettings`, the scene lists it, `RemoveInput`;
4. checks the OBS log for the `[streamwizard-live] loaded` line, for
   `streamwizard-live.so` under "Loaded Modules", and that libobs logged no
   load, init or locale failure for the module.

It exits non-zero on any failure and then prints the end of the OBS log.
`SWIRL_LOAD_TEST_TIMEOUT_S` (default 120) is how long it waits for
obs-websocket.

## Windows

### Cross build (WSL, MinGW-w64)

Needs `mingw-w64` (apt; GCC 13 `win32` thread model, so no winpthread),
the Rust target `x86_64-pc-windows-gnu`, the obs-studio checkout next to
this repo (`../obs-studio`, read-only: only `git archive`) and an OBS on
the Windows host:

```
scripts/obs-plugin/windows-cross-build.sh
```

- Headers: `libobs/` of tag `OBS_TAG` (default `33.0.3`, the test OBS's
  `OBS_VERSION`; from the `obs-studio` checkout next to the main checkout)
  via `git archive`
  into the build dir, plus a generated `obsconfig.h` (only
  `OBS_RELEASE_CANDIDATE`/`OBS_BETA`; no simde needed on x86_64).
- obs.dll: an import lib generated from the export table of
  `$OBS_DIR/bin/64bit/obs.dll` (default: the portable test OBS
  `obs-portable-<OBS_TAG>`, set up first if missing; read only). The build fails if that DLL's FileVersion is not `OBS_TAG`.
- FFmpeg (SWIRL-27): OBS's own `avcodec-<major>.dll`,
  `avutil-<major>.dll` and (SWIRL-175) `swresample-<major>.dll` from the
  same `bin/64bit`, import libs generated
  the same way. Headers from the obs-deps release `OBS_TAG` was built with:
  version, base URL and windows-x64 sha256 from the tag's
  `CMakePresets.json` (33.0.3: `2026-10-23`, FFmpeg n8.1.2,
  `avcodec-62.dll`, `avutil-60.dll`, `swresample-6.dll`; 32.1.1: `2025-08-23`,
  `windows-deps-2025-08-23-x64.zip`, sha256 `8de229cf…87ffc1`, FFmpeg
  n7.1.1), downloaded once into `%USERPROFILE%\swl\downloads\obs-deps-<version>\`
  and checked; only `include/libavcodec`, `include/libavutil` and
  `include/libswresample` are extracted into the build dir. The header
  majors must match the DLLs (33.0.3: 62 / 60 / 6; 32.1.1: 61 / 59 / 5),
  or the build fails.
- Rust core: `cargo rustc --release -p ffi --target x86_64-pc-windows-gnu
  --crate-type staticlib` with fat LTO, own target dir under the build dir;
  native libs from `--print native-static-libs`. LTO because rustc emits
  one `.text` per object for windows-gnu, so `--gc-sections` cannot drop
  unused core code (1.5 MB without, ~0.5 MB with).
- Link: `-static -static-libgcc`, C only (no libstdc++). MinGW's `EXPORT`
  is not `dllexport`, so a `.def` lists the entry points libobs looks up
  (`os_dlsym` in `libobs/obs-module.c`) that the shim defines; nothing
  else is exported.
- Checks (the script fails otherwise): imports only Windows system DLLs,
  `obs.dll` and exactly `avcodec-<major>.dll` / `avutil-<major>.dll` /
  `swresample-<major>.dll`;
  exports only `obs_module_*`; the decoder objects define only `swirl_*`
  globals; no phone-side code in the core (SWIRL-153: `cargo tree -p ffi`
  has no `sender`, `phone-ffi`, `jni`, `jni-sys`, `cesu8` or `combine`, and
  the staticlib has no symbols of those crates and no `Java_*`).
- Output in `plugins/obs/build-windows/dist/`, two layouts (from the
  32.1.1 sources):
  - `portable/`: `obs-plugins/64bit/streamwizard-live.dll` and
    `data/obs-plugins/streamwizard-live/locale/` into the OBS root
    (`libobs/obs-windows.c`, relative to `bin/64bit`). The only layout a
    portable OBS loads.
  - `programdata/`: `streamwizard-live/bin/64bit/streamwizard-live.dll`
    and `streamwizard-live/data/locale/` into
    `C:\ProgramData\obs-studio\plugins\` (`AddExtraModulePaths` in
    `frontend/widgets/OBSBasic.cpp`, skipped in portable mode).
  - Both: `streamwizard-live-LICENSE.txt` and `streamwizard-live-NOTICE.md`
    next to the DLL (SWIRL-153). `windows-portable-obs.sh install` copies
    only the DLL and the data into the test OBS.

Built 2026-11-21 (SWIRL-27): 754 KB; imports `obs.dll`, `avcodec-61.dll`,
`avutil-59.dll`, `bcryptprimitives.dll`, `KERNEL32.dll`, `msvcrt.dll`,
`ntdll.dll`, `api-ms-win-core-synch-l1-2-0.dll`, `WS2_32.dll`. Built
2026-11-22 (SWIRL-153, without the phone side): 624 KB (781 KB just
before), the same imports.

### Portable test OBS

```
scripts/obs-plugin/windows-portable-obs.sh setup     # download, unpack, seed config
scripts/obs-plugin/windows-portable-obs.sh install   # copy dist/portable into it
scripts/obs-plugin/windows-portable-obs.sh reset-config
```

Everything lives in `%USERPROFILE%\swl\` (`SWL_WIN_DIR`); nothing else on
Windows is written, and the installed OBS is not touched.

`OBS_VERSION` picks the version: `33.0.3` by default since SWIRL-211
(2026-11-26); `32.1.1` is the earlier test OBS, which every measurement up
to that day was made on. Each version has its own
`downloads/obs-<version>/`, `obs-portable-<version>/` and launcher; they
share the websocket port, so only one runs at a time. `OBS_VERSION=32.1.1`
in front of any of the Windows scripts (build, install, tests) uses the
earlier one. The paths below name 32.1.1; for 33.0.3 read `33.0.3` there.
OBS 33 keeps its own plugins in `core/`; `obs-plugins/64bit/` and
`data/obs-plugins/` still load ours.

Checked on 33.0.3 (2026-11-26, obs-websocket 5.7.6, Windows 11 25H2): the
load test and the idle plugin test pass, and `windows-av-sync-test.sh
--srt-sender` (120 s) gives the same as on 32.1.1 with the same code:
plugin A/V -2.0 ms mean, 1.7 ms stdev, 121 of 121 flashes, no freeze
(32.1.1: -3.4 ms, 2.0 ms). Both show the plugin's A/V sliding about
-30 ms per 10 min in that run, which the 2026-11-24 runs did not
(-0.16 ms, 0.07 ms); that is the plugin or the test, not the OBS version.
Not yet checked on 33.0.3: a phone stream and the latency test.

Source icon (SWIRL-211, SWIRL-260): built against libobs 32.2 or newer,
the source shows the StreamWizard logo (`data/icons/streamwizard-dark.png`
for dark themes, `streamwizard-light.png` for light ones;
`OBS_ICON_TYPE_CUSTOM` with `get_dark_icon` / `get_light_icon`). That
covers the Linux build (the PPA's 32.2) and the Windows build (33.0.3).
Older libobs has no custom source icons, so a build against 32.1 or
earlier keeps the media icon.

- `downloads/obs-32.1.1/`: `OBS-Studio-32.1.1-Windows-x64.zip` from the
  GitHub release, sha256 pinned in `windows-common.sh` (from the release
  API's asset digest) and checked.
- `obs-portable-32.1.1/`: the unpacked zip, with `portable_mode.txt`,
  `disable_updater.txt` and `disable_missing_files_check.txt` in its root
  (`frontend/obs-main.cpp`).
- `Start test OBS 32.1.1.cmd`: double-click launcher for trying the plugin
  by hand (`--portable --multi`, so it runs next to the installed OBS).
- Config in `obs-portable-32.1.1/config/obs-studio/`: `user.ini`
  `FirstRun=true` (no auto-config wizard, and the default scene gets no
  Desktop Audio or Mic/Aux, so no audio device is opened or monitored);
  `global.ini` with `LastVersion`, `EnableAutoUpdates=false` and
  What's New counters; obs-websocket on port **4466** without auth (4455
  is the default port of an installed OBS).

### Load test

```
scripts/obs-plugin/windows-load-test.sh [--no-build]
```

1. Cross build, `setup`, `reset-config` (fresh config each run, so no old
   crash sentinel: 32.1.1 has no flag to skip the unclean-shutdown
   dialog), `install`.
2. Preflight: no process runs from the portable `obs64.exe` and port 4466
   is free.
3. Starts `obs64.exe --portable --multi --disable-updater
   --disable-missing-files-check --verbose` via `Start-Process`
   (working dir `bin\64bit`, minimized) and records the PID.
4. `load_test.ps1` (`ClientWebSocket`, nothing to install): `GetVersion`,
   `streamwizard_source` in `GetInputKindList`, no Desktop Audio/Mic
   inputs (`GetSpecialInputs`), `CreateInput`, `GetInputSettings`,
   `GetSceneItemList`, `RemoveInput`, gone.
5. Stops that PID: `CloseMainWindow()`, 15 s, then kills that PID only,
   after checking its executable path. Other OBS processes are never
   touched; there is no name-based kill.
6. Log checks on `config/obs-studio/logs/` (copied to
   `build-windows/load-test-obs.log`): the `[streamwizard-live] loaded`
   line, `streamwizard-live.dll` under "Loaded Modules", portable mode, no
   `LoadLibrary failed` / not loaded / skipped / init / en-US locale
   failure, no unclean-shutdown detection.

Passed 2026-11-21: OBS 32.1.1, obs-websocket 5.7.3, Windows 11 25H2,
graceful exit. With a UI locale other than en-US (e.g. en-GB) libobs logs
`Failed to load 'en-GB' text` for the module and falls back to en-US; the
test ignores that. The first start of the portable `obs64.exe` brings up
a Windows Firewall prompt (OBS listens beyond loopback);
127.0.0.1 works either way.

## Plugin connection (SWIRL-26)

### What the shim does

- One `swirl_client` per OBS process, started when the first StreamWizard
  source exists and `dev-connection.json` is in the module config dir
  (portable OBS: `config/obs-studio/plugin_config/streamwizard-live/`).
  The file holds the ingest address, the plugin session id and its
  secret (written by the stack's `session`; never logged). Without it the
  plugin gets its sessions from the rest-api ([Session
  exchange](#session-exchange-swirl-223)); with neither, the sources show
  "No plugin connection configured" and the log says why once.
- Each source: a "Feed" picker (setting `feed_id`, [Feed
  picker](#feed-picker-swirl-229)) and an "Output key" property for
  development (password field, used only while no feed is picked), a slot
  (0..63). Every create, update and destroy pushes the whole set. The
  status line in the properties shows the state when they open.
- A failed client (SWIRL-130; its thread hit an internal error or the
  end of its transmit counter): every source shows "Feed: plugin
  connection failed, waiting for new credentials", the pictures stay
  ("Stopped feed" below), and the log says `source '<name>': plugin connection failed`. The shim
  stops that client on OBS's destroy task thread (`failed client stats:
  ...` in the log) and looks for new credentials at once, then after 1,
  2, 4, 8 s and every 10 s. The same `dev-connection.json` never starts a
  second client in one OBS run (its secret is used up); a new
  `plugin-test-stack.sh session` does, and then the sources recover by
  themselves (`plugin connection restarted with new credentials`, the
  set pushed again, decoding from the next keyframe).
- A lost connection (SWIRL-172; e.g. the ingest restarted and refuses the
  old session): after 5 s without an answer (about 10 s on an idle
  connection) every source shows "Feed: connection lost, waiting for new
  credentials", the pictures stay, and the log says `plugin connection lost: the ingest is
  silent`. The client keeps running and probing every
  second while the shim looks for new credentials with the same backoff.
  If the ingest answers again first, nothing is restarted. Once a new
  `plugin-test-stack.sh session` exists, the lost client is stopped
  (`lost client stats: ...`) and a new one starts on it, as after a
  failure. The running ingest picks the new session up by itself; no
  ingest restart.
- Log lines (keys never appear; the numbers are an example):

  ```
  [streamwizard-live] plugin client started: session 00000000000000aa, ingest 127.0.0.1:7001
  [streamwizard-live] source 'swl-real-a': offline
  [streamwizard-live] source 'swl-bogus': unknown key
  [streamwizard-live] source 'swl-real-a': live, latency 2376.5 ms (min 2376.3 max 2376.8), 300 video / 470 audio frames, 6012 kbit/s, ...   (every 10 s while frames arrive)
  [streamwizard-live] client stats: connection 1, datagrams in 22 out 14, ...                (at unload)
  ```

### Session exchange (SWIRL-223)

The cloud OBS gets its plugin sessions from the rest-api. Environment
variables, read once at module load:

| Variable | Meaning |
|---|---|
| `SWL_API_URL` | The rest-api base URL, e.g. `https://api.example`. No default: unset, the exchange is off. |
| `SWL_PLUGIN_TOKEN_FILE` | The file with the plugin token (`swlp_` + 43 characters). Mode 0600 or 0400, read at every call, never written. Unset, the exchange is off. |
| `SWL_PLUGIN_ALLOW_HTTP` | `1` allows plain `http://` to a host that is not a literal loopback IP (local container). Logged as a warning. Plain http to `127.0.0.1` or `[::1]` needs no flag. |

What the plugin does without `dev-connection.json` (the dev file is
always looked at first and works as before):

- When the first StreamWizard source exists, the core asks for a session
  (`POST /api/obs-plugin/sessions`) on its own thread (`swl-auth`) and
  starts the client from it. The session secret and the token never
  reach the shim, a setting, a scene file or the log.
- After a failure or a lost connection it asks for a new one, with the
  waits the core holds: errors 2 s doubling to 30 s, 429 its
  `Retry-After`, 403 60 s, and sessions whose client dies young 5, 10,
  20, 40, then 60 s apart. A lost client keeps running until the new
  session is ready; if it comes back before anything was asked for,
  nothing is spent.
- 401: the token is dead. The sources show "the plugin token was
  refused" and the token is never sent again; a new token in the file is
  picked up by itself (looked at every 10 s). 403: "the account has no
  access", tried again every minute.
- The session is renewed 1 h before its end while the client is
  connected. At OBS exit it is ended (at most 1 s).
- Log lines (examples):

  ```
  [streamwizard-live] plugin session exchange on: sessions come from the rest-api in SWL_API_URL, with the token in SWL_PLUGIN_TOKEN_FILE
  [streamwizard-live] plugin session requested
  [streamwizard-live] plugin session received: session 00000000000000aa, ingest ingest.example:7001, latency 300 ms, expires in 86400 s
  [streamwizard-live] plugin client started: session 00000000000000aa, ingest 10.0.0.2:7001, latency 300 ms (from the credentials)
  [streamwizard-live] plugin connection started with new credentials
  [streamwizard-live] plugin token refused (401): the token is unknown, revoked or expired; ...
  [streamwizard-live] plugin session ended: session 00000000000000aa     (at unload)
  ```

Check of the session exchange in a real OBS, in a rig (no lock needed;
the local rest-api must run):

```
scripts/obs-plugin/rig-exchange-test.sh [--short] [--keep] [--no-build]
```

The rig OBS starts without a dev connection file, with a plugin token for
the rig's test user (`rig.sh obs up --exchange`). The test checks: live
from a session of the exchange; `docker restart` of the rig's ingest
during the stream, then a new session and live again in the same OBS
process; latency before and after; every client on its own session id;
no token or session secret in the log, config directory, scene collection
or environment; and after a revoke one 401 and no further request. Start
it on a rig that is down (a kept rig confuses the start check).

### Feed picker (SWIRL-229)

With the exchange on, the source properties list the account's feeds
by name (`GET /api/obs-plugin/feeds` with the plugin token, on the
`swl-auth` thread; the OBS UI never waits for it). Settings:

| Setting | Meaning |
|---|---|
| `feed_id` | The picked feed's id (a uuid, not a secret). Set: the source subscribes with it. Empty ("None"): it subscribes with `output_key`. |
| `output_key` | Development only (dev sessions, test rigs): the output key, used while `feed_id` is empty. |

- Opening the properties asks for the list when the last one is older
  than 30 s; "Refresh feed list" asks at once. The open properties
  rebuild themselves when the list is in.
- Auto-pick (SWIRL-408): when the account has exactly one feed, a source
  whose `feed_id` was never set and whose `output_key` is empty picks it
  by itself, also when made through obs-websocket (the list is asked for
  at source create). An explicit "None" or a saved feed is never changed.
  A pick that lands while the properties dialog is open is undone by
  Cancel. Dev rigs: put `output_key` in CreateInput.
- Info line: "Not logged in" (exchange off, no readable token, or the
  token refused: 401), "no access" (403), "No feeds on this account",
  or "could not be loaded" (network, 429, 5xx, bad answer).
- A saved `feed_id` stays selected when the list cannot be loaded
  ("Saved feed (list not loaded)", e.g. after an OBS restart with the
  rest-api down) and when the list no longer has it ("Saved feed (not
  found on this account)"); the ingest then reports it as unknown, shown
  as "Feed: not found".
- No environment variables of its own: it uses `SWL_API_URL` and
  `SWL_PLUGIN_TOKEN_FILE` above. Log lines: `plugin feed list loaded: N
  feeds`, `plugin feed list not loaded: <reason>`.
- Rig test (SWIRL-230, no lock; starts its own rest-api from a checkout
  with the feeds route): `scripts/obs-plugin/rig-feed-picker-test.sh
  [--keep] [--no-build]`: feed kept over an OBS restart (also with the
  rest-api down) and a scene collection export/import, the export
  checked for keys and secrets, rename/deactivate, the list states.

### Trying it by hand

1. Build and install into the portable OBS:
   `scripts/obs-plugin/windows-cross-build.sh`, then
   `scripts/obs-plugin/windows-portable-obs.sh setup` and `install`
   (with the portable OBS closed).
2. `scripts/obs-plugin/plugin-test-stack.sh up` (project `swl-plugin-test`,
   UDP 7001 and 7100; the regular ingest on 7000/9000 keeps running).
3. `scripts/obs-plugin/plugin-test-stack.sh session`: a fresh plugin
   session for your account's output keys, written for the ingest and as
   the portable OBS's `dev-connection.json`. Run it again before every OBS
   start and after every ingest restart (the secret is one-shot; the
   ingest takes only sessions written after it started, and picks them up
   without a restart).
4. Start the portable OBS (`Start test OBS 33.0.3.cmd` in
   `%USERPROFILE%\swl`), add a **StreamWizard** source and paste an output
   key (StreamWizard dashboard, IRL keys) into "Output key". The status
   line shows "Feed: offline" until a phone streams with that key's stream
   key; the OBS log shows the state changes and the frame counts.
5. `scripts/obs-plugin/plugin-test-stack.sh status` / `logs` for the
   ingest side, `down` when done.

### Automated test

```
scripts/obs-plugin/windows-plugin-test.sh [--no-build] [--keep-stack] [--live]
```

Builds, resets the portable OBS config, installs, brings the stack up,
makes a fresh session, starts the portable OBS, creates `swl-real-a` and
`swl-real-b` (the account's first active output key, two slots) and
`swl-bogus` (an unknown key) over obs-websocket (the key goes through a
temp file that `plugin_test.ps1` deletes after reading; it is never
printed), waits, closes that OBS, checks the logs and brings the stack
down. Idle (default, 35 s): offline / offline / unknown key in the OBS
log, every steady 10 s interval at the ingest exactly 2 in / 4 out, 0
`DATA`, ingest totals = client totals.

If another portable OBS from `%USERPROFILE%\swl` is open (e.g. started
by hand), the scripts refuse to touch it. Use a second copy instead:
`SWL_WIN_DIR=/mnt/c/Users/<you>/swl/swirl26 SWL_WS_PORT=4467` for
`windows-portable-obs.sh setup`, `windows-load-test.sh` and
`windows-plugin-test.sh` (copy the verified zip into its
`downloads/obs-32.1.1/` to skip the download). Passed 2026-11-21 this
way: OBS 32.1.1, obs-websocket 5.7.3, Windows 11 25H2.

### Live part (needs a phone or the emulator)

1. Close the portable OBS, then
   `scripts/obs-plugin/windows-plugin-test.sh --keep-stack --live`
   (with `SWL_WIN_DIR`/`SWL_WS_PORT` as above if needed). It waits 180 s
   (`SWL_PLUGIN_TEST_WAIT_S`) after creating the sources and prints
   `>>> start the phone/emulator stream now`.
2. Stream from the app with the stream key that owns the output key, to
   the plugin test ingest on UDP 7100: the emulator reaches the PC at
   `10.0.2.2:7100`, the S24 at `<PC LAN IP>:7100` (needs a Windows Firewall
   rule for UDP 7100, like the one for 7000 in architecture §16). Use the
   app's ingest override, or point rest-api's `LIVE_INGEST_ENDPOINTS` at
   port 7100 for the run. The stack's ingest looks the session up at
   `host.docker.internal:8080` like the regular one.
3. The checks: the ingest logs `plugin feed live`; `swl-real-a` and
   `swl-real-b` go live in OBS less than 1 s after it (OBS log time vs the
   ingest log, converted with the Windows UTC offset); both log frame
   counts; `swl-bogus` never goes live.
4. Stop the stream, then `scripts/obs-plugin/plugin-test-stack.sh down`.

### Stopped feed

A feed that goes offline or has an unknown key, a lost connection and a
failed client do not clear the picture: the pipeline is flushed and the
last picture stays (offline first plays out the frames still on their
way, SWIRL-306). Only a change of the output key clears the picture at
once. The plugin does not track outages or draw an away picture: outage
handling and BRB belong to the auto switcher (SWIRL-272).

## Decoding (SWIRL-27)

- Threads: the core's client thread (`on_frame`, all slots) only copies a
  frame into its slot's bounded queue and signals. Each source has a
  decode thread (`swl-decode`) that owns the FFmpeg objects and calls
  `obs_source_output_video` / `_audio`. Slot -> pipeline table under its
  own mutex (never held while calling into the core); destroy unpublishes
  the slot, then stops and joins the thread, then frees.
- Queue bound: 2 s of media (capture time span), 1024 frames or 32 MiB.
  Overflow: drop the queued media (the latest configs stay), flush the
  decoders, drop video until the next keyframe, request a keyframe
  (`swirl_client_request_keyframe`, from the decode thread).
- Video: the latest `VIDEO_CONFIG` goes in front of every keyframe
  (Annex B in-band); codec from its first NAL (H.264 7, HEVC 32/33); the
  decoder (re)opens at a keyframe when the codec changes. Low delay, slice
  threads only. Packet pts = `capture_ts_us`; OBS timestamp = pts × 1000
  ns. Pixel formats: yuv420p/yuvj420p -> I420, nv12 -> NV12, yuv420p10 ->
  I010, p010 -> P010 (others are logged once and skipped); colorspace and
  range from the frame (untagged: BT.709 limited).
- Audio: `AUDIO_CONFIG` is the AAC decoder's extradata (reopened when it
  changes); sample format mapped generically (AAC: float planar); same
  timestamp rule as video, so OBS keeps them aligned.
- Errors: a video send/receive error drops video until the next keyframe
  and requests one. A feed that goes offline / unknown key, a lost
  connection or a failed client flushes the decoders and keeps the
  picture; a new output key clears it. The plugin never changes a
  source's audio monitoring.
- **Decoder** property: `Auto` (default), `Hardware (GPU)`, `Software
  (CPU)`. Hardware is D3D11VA on Windows and NVDEC (CUDA) on Linux
  (SWIRL-439), pictures downloaded to NV12/P010 with
  `av_hwframe_transfer_data` (as OBS's media source). On Linux Auto always
  decodes in software; only Hardware uses NVDEC. On Windows Auto tries
  hardware first and falls back to software on any hardware init or decode
  error (logged once). Hardware has no fallback on either system: there is
  no picture, and the properties show the error ("the hardware decoder could
  not be opened" on a node where CUDA doesn't work).
- Properties show the feed state (live: with the end-to-end latency,
  `Feed: live · latency 2.37 s`, or `Feed: live · latency: measuring…`
  until known; see below), the decoder error if any, a decoding
  line (codec, size, fps, decoder, pictures, audio frames, errors,
  keyframe requests) and a link line (RTT, frames lost, gated, NACKs sent,
  kbit/s of this source). Every 10 s while frames arrive the log has:

  ```
  [streamwizard-live] source 'swl-latency-plugin': live, latency 2376.5 ms (min 2376.3 max 2376.8), 300 video / 469 audio frames, 90 kbit/s; H.264 1920x1080 30.0 fps, decoder hardware (D3D11VA), decoded 586 pictures / 916 audio (peak -5.8 dBFS), errors 0 (+0), keyframe requests 0, dropped 2, overflows 0; sync: slack min 73.8 ms, late pictures 1, early pictures 0, held pictures 0, audio tick phase -6.5 ms, clock anchors 1, audio re-placed 0, audio late 0; link srtt 0.9 ms, lost 0, gated 0, nacks 0, clock synced (uncertainty 0.6 ms)
  ```

  (lost / gated / nacks and the clock sync are the connection's; peak is
  the decoded audio's peak in the interval, "silent" for digital silence.
  SWIRL-177: `held pictures` counts pictures whose frame waited encoded
  because 8 decoded pictures were already waiting for their ticks, i.e.
  slack above 8 frame intervals; sync holds, latency is higher than
  needed. `early pictures` counts pictures OBS showed before their tick;
  it should stay 0. Slack above 8 frames for 10 s logs one warning.)
- End-to-end latency (SWIRL-101): per video picture with a capture age
  from the core, `capture_age_us + (the OBS render tick it is shown on -
  the OBS time of the on_frame callback)`, i.e. phone sensor timestamp ->
  the tick the plugin hands the picture to OBS for (a late picture: the
  later tick it actually gets). Included: both latency budgets, the
  transport, the decode queue, decoding and the presentation margin.
  Not included: the camera's exposure before its sensor timestamp, and
  OBS's own render -> output / encoder delay after the source's tick.
  Pictures without a capture age (clock not in sync yet) and audio count
  nothing. The 10 s line has the interval's mean, min and max (`latency -`
  when none; the first `latency <n> ms` is the mean, as
  `scripts/av-sync/glass-to-glass.py` reads it); the properties show the
  mean of the last completed 1 s window (not known after 2 s without
  pictures). Values outside 0..60 s are never shown: logged once as a
  warning, counted as `N out of range`. Feed offline, unknown key,
  disconnect and a presentation re-anchor start a new interval. The
  `client stats` line at unload adds `clock synced`, `clock uncertainty`
  and `clock maps`.
- Tests: `ctest` in the Docker build runs `swirl-conn-test`,
  `swirl-feeds-test`, `swirl-stats-test`, `swirl-decode-trace-test` (the
  frame timing trace), `swirl-media-test` (codec
  detection, format mapping) and `swirl-decode-test` (the pipeline on
  `crates/ingest/tests/fixtures` against real libobs + FFmpeg with the
  output functions stubbed: every frame decoded with exact timestamps,
  joining mid-GOP, overflow + keyframe request, garbage input, a reset
  clears the picture; the latency of every picture exact against the
  stubbed tick grid, frames without an age and audio skipped, out of
  range suppressed, reset on offline and on a re-anchor; SWIRL-177: at
  slack 300, 500, 700, 1050 ms and rising 80 -> 700 ms every picture on
  the tick of its audio, audio not held, at most 8 decoded pictures
  waiting; SWIRL-190: two sources on one clock, one late by 150 ms,
  re-anchors only its own offset while the healthy one keeps its
  mapping, latency and audio; a lasting decode delay re-anchors once, a
  draining stall not at all; `--sources` runs only these). Its audio stubs drive a model of OBS's audio path
  (`tests/obs_audio_model.c`, SWIRL-184/103): after restarts 5..150 ms
  off OBS's chain, provisional -> placed, and decode stalls / late
  releases that make OBS underrun, every audio frame must be mixed at its
  own timestamp, with no audio buffering added by OBS
  (`swirl-decode-test <fixtures> --audio` runs only those cases).
- Fault injection (tests only, SWIRL-103): a build with
  `SWIRL_FAULT_INJECTION` (CMake `-DSWIRL_FAULT_INJECTION=ON`; Windows:
  `SWL_CORE_FEATURES=fault-injection scripts/obs-plugin/windows-cross-build.sh`)
  takes the source setting `fault_decode_stall_ms`: set it with
  obs-websocket `SetInputSettings` (`{"fault_decode_stall_ms": 200}`) and
  that source's decode thread stalls once for 200 ms (logged as `fault
  injection: decode thread stalls for 200 ms`; the setting resets to 0).
  OBS then underruns; the plugin logs `audio re-placed (late audio)` and
  the audio returns to its offset. SWIRL-190: `fault_decode_delay_ms`
  (e.g. `{"fault_decode_delay_ms": 150}`) decodes that source's video
  150 ms after its arrival from then on, audio passing it (a slow
  decoder; at most 1000 ms; logged when it changes; it stays set until
  set to 0). SWIRL-177: `fault_present_delay_ms` (0 to 900) presents that
  source's audio and video that many ms later than the presentation
  clock would, so its picture slack rises by as much without a re-anchor
  (for the back-pressure check in OBS). Change it in steps of a few ms
  per second (e.g. 2 ms every second): the audio follows by resampling,
  up to about 3 ms/s; faster, it is re-placed. Never ship such a build (the load log line says it has fault
  injection).
- Live check (2026-11-21, portable OBS 32.1.1, emulator stream H.264
  1280x720 and the fake phone's 320x240 + 440 Hz fixture): pictures in
  `GetSourceScreenshot` change over time, `InputVolumeMeters` peak −20.5
  dBFS for the fixture (monitoring off), hardware (D3D11VA, nv12) and
  software (yuv420p) both at ~30 fps with 0 decode errors, switching the
  dropdown reopens the decoder at the next keyframe, offline cleared the
  picture (before SWIRL-231; it now holds it).
  The emulator's microphone delivers digital silence.

## Stats (SWIRL-236)

The full docs: [`STATS-WEBSOCKET.md`](STATS-WEBSOCKET.md) (the events,
every field, when a field is left out) and
[`STATS-SETTINGS.md`](STATS-SETTINGS.md) (settings file, `GetStatus` /
`SetEnabled`, cloud instances). They replace the old plugin's
`WEBSOCKET.md` and `SETTINGS.md` (SWIRL-238).

The plugin sends the obs-websocket vendor events of the old
`streamwizard-obs-stats-plugin` (vendor `streamwizard-stats`), once per
second: `SourceStats` (per scene, scene item and filter load from libobs's
source profiler) and then `OutputStats` (streaming, recording, render,
system and session state). The wire format (field names, JSON types and
which fields are left out when) is the old plugin's `plugin.cpp`;
obs-instance-manager and the web panel read it. Code: `src/swirl-stats.[ch]`
(C port; bundled `deps/obs-websocket-api.h` and
`deps/util/source-profiler.h`), links `obs-frontend-api`. The profiler
functions are looked up at run time (OBS 31+); without them only
`OutputStats` is sent. Without obs-websocket the plugin logs one warning
and sends nothing.

Settings (SWIRL-237, the old plugin's keys and defaults): `enabled`
(default `true`) and `gpuProfiling` (default `false`), in
`plugin_config/streamwizard-live/stats.json` in the OBS config dir. Read
once at start; when that file does not exist, the old plugin's
`plugin_config/streamwizard-obs-stats/config.json` is read instead (never
written). Vendor requests on `streamwizard-stats`: `GetStatus` (`enabled`,
`gpuProfiling`, `intervalMs`, `version`) and `SetEnabled` (optional
`enabled` / `gpuProfiling`; saves `stats.json`); both answer while stats
are off. When the old plugin (module `streamwizard-obs-stats`) is loaded
too, this plugin logs one warning and sends no stats. Test:
`scripts/obs-plugin/stats-test.sh` (headless OBS, Docker, cases a to f;
builds the old plugin as a fixture with
`scripts/obs-plugin/build-old-stats-plugin.sh`) and ctest
`swirl-stats-test`.

Side-by-side check against the old plugin (SWIRL-238):
`scripts/obs-plugin/stats-compare.sh [--seconds 60]`. One headless OBS in
Docker (no network; an ffmpeg RTMP sink on its loopback), one scene
collection built once through obs-websocket (two scenes, one nested in the
other, a color source with an enabled and a disabled filter, a media
source, a group, a hidden item). Run OLD: the old plugin installed (this
one steps aside). Run NEW: the same config dir without it. Both follow the
same actions (idle, stream, record on and off, studio mode on and off,
stream off) and record every vendor event. `stats_compare.py` then compares
field names, JSON types, presence per phase, exact values and measured
ranges (each with a printed rule) and the event timing; it prints PASS or
FAIL and writes `report.txt` next to the recordings
(`plugins/obs/build-stats-compare/<time>/`, git-ignored).
`--compare-only DIR` compares saved recordings again without Docker. The
result of the last full run is in
`docs/live/architecture/11-obs-plugin-implementation.md` §11.4 (Stats).

## Tests without OBS

- `cargo test -p ffi`: the C API in Rust, and `tests/c_header.rs` compiles
  `swirl_core.h` as C11 and C++17 with `-Wall -Wextra -Werror -pedantic`
  and checks that it declares every exported function.
- `crates/ffi/tests/c/run.sh`: links C programs against the host
  `libffi.a` through the header and runs them (versions and logging; the
  plugin client against a closed port; a failing client and the
  one-secret rule).
- `tests/swirl_conn_test.c` (ctest `swirl-conn-test`; needs no OBS, the
  command to build it by hand is in the file): the source status with a
  failed client, the locale keys and the restart backoff.
