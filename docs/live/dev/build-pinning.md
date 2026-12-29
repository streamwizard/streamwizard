# Build pinning (SWIRL-510)

Base images, the Rust toolchain, rustup, cargo-ndk and the crates are
pinned. This page says what is pinned,
what still floats and how to move a pin.

## What is pinned

| Input | Where | Pin |
|---|---|---|
| Rust toolchain | `rust-toolchain.toml` | exact version (`channel = "1.100.1"`) |
| Rust build image | `infra/docker/{ingest,rig,switcher}/Dockerfile` | `rust:<same version>-trixie@sha256:…` |
| Runtime image | same files | `debian:trixie-slim@sha256:…` |
| OBS plugin images | `plugins/obs/docker/Dockerfile` | `ubuntu:24.04@sha256:…` (builder default and test stage) |
| rustup in the plugin builder | same file | `RUSTUP_VERSION` + `RUSTUP_SHA256` |
| cargo-ndk | `docs/live/README.md`, `android-check.yml`, `scripts/android/build-native.sh` (setup lines) | `cargo install --locked cargo-ndk@4.1.2` |
| cargo-nextest, cargo-deny | `.github/workflows/rust-check.yml` | version + SHA-256 of the release archive |
| Crates | `Cargo.lock` | builds run `--locked` (Docker images, plugin, Android `build-native.sh`) |

Still floating:

- apt packages in every image (Debian/Ubuntu security updates, `libsrt`).
- The OBS PPA in the plugin images, on purpose (SWIRL-249; the build checks
  the OBS line against `plugins/obs/SUPPORTED_OBS`).
- The shipped plugin builds on the cloud OBS image (`OBS_BASE`, from
  `scripts/obs-plugin/build-artefact.sh`); that image's own Dockerfile
  (`infra/obs-cloud-container/Dockerfile`) uses `ubuntu:24.04` by tag.
- Images in `infra/docker/full-stack/docker-compose.yml` (local stack only).

A digest pin keeps the tag in front of it (`image:tag@sha256:…`) for
readers; Docker uses only the digest. The digests are of the multi-arch
index. The plugin builder still downloads the x86_64 `rustup-init`, so it
builds on x86_64 hosts only.

## Moving a pin

- **Base image** (monthly, or for a security fix): get the index digest and
  replace it in every file that uses the image:

  ```bash
  docker buildx imagetools inspect debian:trixie-slim | grep -m1 '^Digest'
  ```

- **Rust version**: change `rust-toolchain.toml` and the `rust:<version>-trixie`
  image (tag and digest) in the three Dockerfiles in one commit. Then
  `cargo test --workspace --locked` and build the changed images.
- **rustup**: take the version from <https://github.com/rust-lang/rustup/releases>,
  then the SHA-256 from
  `https://static.rust-lang.org/rustup/archive/<version>/x86_64-unknown-linux-gnu/rustup-init.sha256`.
  Download the file and check that `sha256sum` matches before you write it in.

Build each changed image with a throwaway tag and remove it afterwards
(`docker build -t swl-pin-check:<name> …`, `docker rmi`). 

## cargo deny

`deny.toml` checks RustSec advisories, licences and crate sources for the
whole workspace. CI runs it (`rust-check.yml`); to run it yourself:

```bash
cargo install --locked cargo-deny   # once
cargo deny check
```

An advisory that does not apply goes in `[advisories] ignore` with its id
and a reason. A new licence goes in `[licenses] allow` only after a
maintainer approves it.
