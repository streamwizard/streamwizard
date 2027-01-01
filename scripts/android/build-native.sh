#!/usr/bin/env bash
# Build the Rust sender (crates/phone-ffi, JNI bridge to crates/sender) for the
# Android app with cargo-ndk into mobile/android/app/build/generated/jniLibs/buildRustJni/<abi>/libphone_ffi.so
# (SWIRL-18). Gradle's buildRustJni task runs this script before every APK
# build and packages that directory as generated jniLibs, so running it by
# hand is only needed for other uses. Gradle strips the symbols when it
# builds the APK. Nothing goes to src/main/jniLibs (git-ignored).
#
# Usage: scripts/android/build-native.sh [--debug] [abi...]
#   abi      arm64-v8a (phones) and/or x86_64 (emulator); default both
#   --debug  debug build instead of release
#   SWIRL_JNILIBS_DIR=<dir> puts the libraries elsewhere
#
# Needs: cargo-ndk (`cargo install --locked cargo-ndk@4.1.2`), the Android NDK
# (ANDROID_NDK_HOME, or the newest one under $ANDROID_HOME/ndk), and the
# Rust targets from rust-toolchain.toml (rustup installs them on first use).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="${SWIRL_JNILIBS_DIR:-$REPO_ROOT/mobile/android/app/build/generated/jniLibs/buildRustJni}"
# Must match minSdk in mobile/android/app/build.gradle.kts.
PLATFORM="${SWIRL_ANDROID_PLATFORM:-26}"

profile=release
abis=()
for arg in "$@"; do
  case "$arg" in
    --debug) profile=debug ;;
    arm64-v8a|x86_64|armeabi-v7a) abis+=("$arg") ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
if [[ ${#abis[@]} -eq 0 ]]; then
  abis=(arm64-v8a x86_64)
fi

if [[ -z "${ANDROID_NDK_HOME:-}" && -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/ndk" ]]; then
  ANDROID_NDK_HOME="$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)"
  export ANDROID_NDK_HOME
fi

targets=()
for abi in "${abis[@]}"; do
  targets+=(-t "$abi")
done
release_flag=()
if [[ "$profile" == release ]]; then
  release_flag=(--release)
fi

# File names and line numbers for a crash report (upload-symbols.sh). They
# stay out of the app: Gradle strips the library.
export CARGO_PROFILE_RELEASE_DEBUG=line-tables-only

cd "$REPO_ROOT"
cargo ndk "${targets[@]}" -P "$PLATFORM" -o "$OUT" build -p phone-ffi --locked "${release_flag[@]}"

for abi in "${abis[@]}"; do
  lib="$OUT/$abi/libphone_ffi.so"
  printf '%-12s %s (%s bytes)\n' "$abi" "${lib#"$REPO_ROOT"/}" "$(stat -c %s "$lib")"
done
