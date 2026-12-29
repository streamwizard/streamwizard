# StreamWizard Live OBS plugin: licence notice

Copyright (c) 2026 StreamWizard.

The StreamWizard Live OBS plugin (`streamwizard-live`) is free software:
you can redistribute it and/or modify it under the terms of the GNU General
Public License as published by the Free Software Foundation, either
version 2 of the License, or (at your option) any later version
(SPDX: `GPL-2.0-or-later`). It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General
Public License in `LICENSE` (next to this file) for more details.

## Source

The plugin is built from these directories of this repository:

| Path | Licence | What |
|---|---|---|
| `plugins/obs/` | GPL-2.0-or-later | the C shim (`src/`), its tests, locale data, build files (`CMakeLists.txt`, `docker/`, `windows/`) and tools (`tools/`) |
| `crates/ffi/` | MIT | the plugin's Rust core: its C API (`src/c_api.rs`, header `include/swirl_core.h`) |
| `crates/feed-client/` | MIT | the plugin side of a plugin connection |
| `crates/plugin-auth/` | MIT | the exchange client: trades the plugin token for a plugin session over HTTPS (SWIRL-223) |
| `crates/protocol/` | MIT | the StreamWizard Live protocol (packet format, crypto, reliability) |

The four crates are MIT on their own (root `LICENSE`). MIT code may be part
of a GPL program, so the plugin as a whole stays under the GPL.

Bundled third-party headers (SWIRL-236), unchanged copies with their own
copyright headers, both GPL-2.0-or-later:

| Path | From | Copyright |
|---|---|---|
| `plugins/obs/deps/obs-websocket-api.h` | obs-websocket (obs-websocket's plugin API) | Copyright (C) 2016-2021 Stephane Lepin <stephane.lepin@gmail.com>, Copyright (C) 2020-2022 Kyle Manning <tt2468@gmail.com> |
| `plugins/obs/deps/util/source-profiler.h` | OBS Studio (`libobs/util/source-profiler.h`) | Copyright (C) 2023 by Dennis Sädtler <dennis@obsproject.com> |

Test and analysis code that models OBS Studio 32.1's audio and video path
(from `libobs/obs-source.c`, `libobs/obs-audio.c` and
`libobs/media-io/audio-io.c`, GPL-2.0-or-later, Copyright (C) 2023 by Lain
Bailey <lain@obsproject.com>). It is GPL-2.0-or-later too and is not part of
the plugin binary:

| Path | What |
|---|---|
| `plugins/obs/tests/obs_audio_model.c`, `plugins/obs/tests/obs_audio_model.h` | model of the audio path of one async source, for the tests |
| `plugins/obs/tools/plugin-presentation-model.py` | model of the plugin's presentation and OBS's async audio and video |
| `plugins/obs/tools/presentation-model.py` | model of the plugin's presentation clock on OBS's render ticks |

Nothing else of the repository is linked into the plugin. The rest of the
repository, including the phone side (`crates/sender`, `crates/phone-ffi`),
is MIT (see the repository's root `LICENSE`).
Building the plugin also needs the workspace files at the repository root
(`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`) and, for the Windows
build, `scripts/obs-plugin/windows-cross-build.sh` and
`scripts/obs-plugin/windows-common.sh`. All of them are in this repository.

The plugin binary runs in StreamWizard's cloud OBS and is not offered for
download.

## Libraries the plugin links

Dynamically, provided by OBS Studio and not shipped with the plugin:

| Library | Licence |
|---|---|
| OBS Studio's libobs (`obs.dll`, `libobs.so`) | GPL-2.0-or-later |
| OBS Studio's obs-frontend-api (`obs-frontend-api.dll`, `libobs-frontend-api.so`), since SWIRL-236 | GPL-2.0-or-later |
| FFmpeg's libavcodec, libavutil and libswresample, the build OBS uses | Windows, OBS 33.0.3 (`avcodec-62.dll`, `avutil-60.dll`, FFmpeg n8.1.2) and OBS 32.1.1 (`avcodec-61.dll`, `avutil-59.dll`, FFmpeg n7.1.1), both built with `--enable-gpl --enable-version3`: GPL-3.0-or-later, as reported by `avcodec_license()` / `avutil_license()` in those DLLs. Linux, Ubuntu 24.04 `libavcodec60` / `libavutil58` 6.1.1 (the FFmpeg the OBS PPA links): GPL-2.0-or-later, as reported by the same strings. Since SWIRL-175 also libswresample from the same build (`swresample-6.dll` in OBS 33.0.3, `swresample-5.dll` in 32.1.1; Ubuntu `libswresample4` 6.1.1); its licence string says GPL version 3 or later in the Windows DLL (read from the file) and GPL version 2 or later on Ubuntu (`swresample_license()`), as for the other two. Other OBS versions and distributions: check their build. |

Statically linked into the plugin's Rust core (third-party Rust crates,
from `cargo tree -p ffi -e normal,no-proc-macro --target
x86_64-unknown-linux-gnu --prefix none -f '{p}|{l}'`; with the HTTPS client
of SWIRL-223: `ureq`, `rustls` with `ring`,
`rustls-platform-verifier`, `serde_json` and what they need. The list is
for Linux, where the plugin runs (our cloud OBS); the Windows developer
test build links a slightly different set and is not listed here.
`plugins/obs/tools/core-gates.sh` checks every licence below against
its allow list in the Linux builds):

| Crate | Version | Licence |
|---|---|---|
| aead | 0.6.1 | MIT OR Apache-2.0 |
| base64 | 0.23.1 | MIT OR Apache-2.0 |
| block-buffer | 0.12.1 | MIT OR Apache-2.0 |
| bytes | 1.12.2 | MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| chacha20 | 0.10.2 | MIT OR Apache-2.0 |
| chacha20poly1305 | 0.11.0 | Apache-2.0 OR MIT |
| cipher | 0.5.2 | MIT OR Apache-2.0 |
| cmov | 0.5.4 | Apache-2.0 OR MIT |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 |
| cpufeatures | 0.3.1 | MIT OR Apache-2.0 |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 |
| ctutils | 0.4.8 | Apache-2.0 OR MIT |
| digest | 0.11.3 | MIT OR Apache-2.0 |
| fixedbitset | 0.5.9 | MIT OR Apache-2.0 |
| getrandom | 0.2.17 | MIT OR Apache-2.0 |
| hkdf | 0.13.0 | MIT OR Apache-2.0 |
| hmac | 0.13.0 | MIT OR Apache-2.0 |
| http | 1.5.0 | MIT OR Apache-2.0 |
| httparse | 1.10.1 | MIT OR Apache-2.0 |
| hybrid-array | 0.4.15 | MIT OR Apache-2.0 |
| inout | 0.2.6 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| log | 0.4.35 | MIT OR Apache-2.0 |
| memchr | 2.8.3 | Unlicense OR MIT |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| openssl-probe | 0.2.2 | MIT OR Apache-2.0 |
| percent-encoding | 2.3.2 | MIT OR Apache-2.0 |
| poly1305 | 0.9.1 | Apache-2.0 OR MIT |
| reed-solomon-simd | 3.1.0 | MIT AND BSD-3-Clause |
| ring | 0.17.14 | Apache-2.0 AND ISC |
| rustls | 0.23.46 | Apache-2.0 OR ISC OR MIT |
| rustls-native-certs | 0.8.5 | Apache-2.0 OR ISC OR MIT |
| rustls-pki-types | 1.16.0 | MIT OR Apache-2.0 |
| rustls-platform-verifier | 0.7.1 | MIT OR Apache-2.0 |
| rustls-webpki | 0.103.17 | ISC |
| serde | 1.0.230 | MIT OR Apache-2.0 |
| serde_core | 1.0.230 | MIT OR Apache-2.0 |
| serde_json | 1.0.157 | MIT OR Apache-2.0 |
| sha2 | 0.11.1 | MIT OR Apache-2.0 |
| subtle | 2.6.1 | BSD-3-Clause |
| thiserror | 2.0.21 | MIT OR Apache-2.0 |
| typenum | 1.20.1 | MIT OR Apache-2.0 |
| universal-hash | 0.6.1 | MIT OR Apache-2.0 |
| untrusted | 0.9.0 | ISC |
| ureq | 3.5.2 | MIT OR Apache-2.0 |
| ureq-proto | 0.7.1 | MIT OR Apache-2.0 |
| utf8-zero | 0.8.1 | MIT OR Apache-2.0 |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
| zmij | 1.0.23 | MIT |

**`ring` and the GPL version.** `ring` is `Apache-2.0 AND ISC`: parts of it
are under Apache-2.0 only. Apache-2.0 is compatible with GPL version 3,
not with version 2. The plugin's own code is GPL-2.0-or-later, so a
plugin binary that contains `ring` is distributed under
**GPL-3.0-or-later**, on Linux too (on Windows it already was, because of
OBS's FFmpeg). `memchr` (`Unlicense OR MIT`) is taken under MIT.

Build-time only, not in the binary: the proc-macro crates `thiserror-impl`,
`serde_derive`, `syn`, `quote`, `proc-macro2` (MIT OR Apache-2.0) and
`unicode-ident` ((MIT OR Apache-2.0) AND Unicode-3.0).

Also in the binary: the Rust standard library (`std`, `core`, `alloc`:
MIT OR Apache-2.0; `compiler_builtins`: MIT AND Apache-2.0 WITH
LLVM-exception AND (MIT OR Apache-2.0)), and in the Windows build, which
links the MinGW-w64 runtime statically, GCC's libgcc (GPL-3.0-or-later
WITH GCC-exception-3.1) and the mingw-w64 CRT (mostly ZPL-2.1, plus
public-domain and permissive files).
