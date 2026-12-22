#!/usr/bin/env bash
# SWIRL-100: cross-builds the StreamWizard OBS plugin for 64-bit Windows in
# WSL with MinGW-w64, against the libobs headers of the OBS version that is
# installed on the Windows host and an import library generated from that
# OBS's obs.dll.
#
# SWIRL-27: the decoder links OBS's own FFmpeg (avcodec-<major>.dll and
# avutil-<major>.dll from the same OBS install, import libraries generated
# from their export tables like obs.dll's; SWIRL-175: swresample-<major>.dll
# too, for the audio resampler). Headers: the obs-deps release OBS_TAG was
# built with (version and windows-x64 sha256 from the tag's
# CMakePresets.json), downloaded once into
# %USERPROFILE%\swl\downloads\obs-deps-<version>\ (sha256-checked); only its
# include/libavcodec, include/libavutil and include/libswresample are
# extracted. Their major versions must match the DLLs'.
#
# Usage: scripts/obs-plugin/windows-cross-build.sh
#   OBS_DIR=<dir>    Windows OBS install (default: the portable test OBS
#                    SWL_WIN_DIR/obs-portable-<OBS_TAG>, see
#                    windows-portable-obs.sh setup);
#                    only bin/64bit/{obs,avcodec-*,avutil-*,swresample-*}.dll are read
#   OBS_TAG=<tag>    libobs headers to build against (default: OBS_VERSION
#                    of windows-common.sh, 33.0.3); must match the version
#                    of OBS_DIR's obs.dll
#   OBS_SRC=<dir>    obs-studio git checkout with that tag (default
#                    obs-studio next to the main checkout, from a git
#                    worktree too); read-only, `git archive` only
#   BUILD_DIR=<dir>  build dir (default plugins/obs/build-windows)
#   JOBS=<n>         cargo jobs (default 4)
#   SWL_CORE_FEATURES=<list>  cargo features of crates/ffi, tests only
#                    (fault-injection: SWIRL-130's manual failure test; it
#                    also builds the C shim with SWIRL_FAULT_INJECTION, the
#                    source settings fault_decode_stall_ms of SWIRL-103,
#                    fault_decode_delay_ms of SWIRL-190 and
#                    fault_present_delay_ms of SWIRL-177: the source's
#                    audio and video presented that many ms later, 0..900,
#                    for high picture slack)
#   SWL_WIN_DIR=<dir>  download cache base (see windows-common.sh)
#
# Output (BUILD_DIR/dist), ready to copy:
#   portable/      obs-plugins/64bit/streamwizard-live.dll
#                  obs-plugins/64bit/streamwizard-live-{LICENSE.txt,NOTICE.md}
#                  data/obs-plugins/streamwizard-live/locale/en-US.ini
#                  (into the root of an OBS install or a portable OBS)
#   programdata/   streamwizard-live/bin/64bit/streamwizard-live.dll
#                  streamwizard-live/bin/64bit/streamwizard-live-{LICENSE.txt,NOTICE.md}
#                  streamwizard-live/data/locale/en-US.ini
#                  (into C:\ProgramData\obs-studio\plugins\)
#
# Fails if the DLL imports anything but Windows system DLLs, obs.dll,
# obs-frontend-api.dll (SWIRL-236: stats) and
# OBS's avcodec/avutil/swresample DLLs (no MinGW runtime DLLs), exports anything but
# obs_module_*, or if the Rust core has phone-side code in it (SWIRL-153).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MODULE=streamwizard-live
PLUGIN_DIR="$REPO_ROOT/plugins/obs"
# Next to the main checkout, also when this runs in a git worktree.
_main_checkout="$(cd "$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"
OBS_SRC="${OBS_SRC:-$_main_checkout/../obs-studio}"
unset _main_checkout
BUILD_DIR="${BUILD_DIR:-$PLUGIN_DIR/build-windows}"
JOBS="${JOBS:-4}"
TARGET=x86_64-pc-windows-gnu
CROSS=x86_64-w64-mingw32-

case "${1:-}" in
  -h|--help) sed -n '2,42p' "$0"; exit 0 ;;
  "") ;;
  *) echo "unknown argument: $1" >&2; exit 2 ;;
esac

log() { echo "[win-build] $*"; }
die() { echo "[win-build] FAIL: $*" >&2; exit 1; }

# SWL_WIN_DIR (the Windows download cache); keeps this script's BUILD_DIR.
SWL_LOG_TAG=win-build
# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$REPO_ROOT/scripts/obs-plugin/windows-common.sh"
OBS_TAG="${OBS_TAG:-$OBS_VERSION}"
if [ -z "${OBS_DIR:-}" ]; then
  OBS_DIR="$SWL_WIN_DIR/obs-portable-$OBS_TAG"
  # The test scripts build before they set the portable OBS up.
  [ -f "$OBS_DIR/bin/64bit/obs.dll" ] ||
    OBS_VERSION="$OBS_TAG" "$REPO_ROOT/scripts/obs-plugin/windows-portable-obs.sh" setup
fi

for tool in "${CROSS}gcc" "${CROSS}dlltool" "${CROSS}objdump" "${CROSS}nm" cargo git tar python3 unzip curl sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool not found (MinGW-w64: apt install mingw-w64)"
done
rustup target list --installed 2>/dev/null | grep -qx "$TARGET" ||
  die "Rust target $TARGET missing (rustup target add $TARGET)"

OBS_DLL="$OBS_DIR/bin/64bit/obs.dll"
[ -f "$OBS_DLL" ] || die "no obs.dll at $OBS_DLL (set OBS_DIR)"
git -C "$OBS_SRC" rev-parse -q --verify "refs/tags/$OBS_TAG" >/dev/null ||
  die "tag $OBS_TAG not in the obs-studio checkout $OBS_SRC (set OBS_SRC)"

version_line="$(grep -m1 -E '^version = "[0-9]+\.[0-9]+\.[0-9]+"' "$REPO_ROOT/Cargo.toml")" ||
  die "no workspace version in Cargo.toml"
PLUGIN_VERSION="$(sed -E 's/^version = "([^"]+)"/\1/' <<<"$version_line")"

mkdir -p "$BUILD_DIR"
BUILD_DIR="$(cd "$BUILD_DIR" && pwd)"

# --- 1. obs.dll version must match the headers ------------------------------
# FileVersion from the DLL's VS_VERSION_INFO resource (UTF-16LE).
dll_version="$(python3 -I - "$OBS_DLL" <<'EOF'
import sys
data = open(sys.argv[1], "rb").read()
key = "FileVersion\0".encode("utf-16le")
i = data.find(key)
if i < 0:
    sys.exit("no FileVersion in " + sys.argv[1])
j = i + len(key)
j += (-j) % 4
end = j
while data[end:end + 2] != b"\0\0":
    end += 2
print(data[j:end].decode("utf-16le"))
EOF
)"
log "obs.dll: $OBS_DLL (version $dll_version), headers: obs-studio $OBS_TAG"
[ "$dll_version" = "$OBS_TAG" ] ||
  die "obs.dll is $dll_version but the headers are $OBS_TAG (set OBS_TAG=$dll_version)"

# --- 2. libobs headers -----------------------------------------------------
SDK="$BUILD_DIR/obs-sdk"
rm -rf "$SDK"
mkdir -p "$SDK"
git -C "$OBS_SRC" archive --format=tar "$OBS_TAG" libobs | tar -x -C "$SDK"
# obs-frontend-api.h (SWIRL-236): frontend/api/ since OBS 31.1, UI/obs-frontend-api/ before.
fe_header="$(git -C "$OBS_SRC" ls-tree -r --name-only "$OBS_TAG" -- frontend/api/obs-frontend-api.h \
  UI/obs-frontend-api/obs-frontend-api.h | head -n1)"
[ -n "$fe_header" ] || die "no obs-frontend-api.h in obs-studio $OBS_TAG"
git -C "$OBS_SRC" archive --format=tar "$OBS_TAG" "$fe_header" | tar -x -C "$SDK"
FRONTEND_INC="$SDK/$(dirname "$fe_header")"
# obsconfig.h is generated by OBS's CMake; for a plugin only the release
# candidate / beta numbers matter (obs-config.h). Everything else in it is
# Linux-only (OBS_*_PATH, GIO/PulseAudio/XCB/Wayland).
rc=0
beta=0
case "$OBS_TAG" in
  *-rc*) rc="${OBS_TAG##*-rc}" ;;
  *-beta*) beta="${OBS_TAG##*-beta}" ;;
esac
cat >"$SDK/libobs/obsconfig.h" <<EOF
/* Generated by scripts/obs-plugin/windows-cross-build.sh for obs-studio $OBS_TAG. */
#pragma once

#define OBS_RELEASE_CANDIDATE $rc
#define OBS_BETA $beta
EOF
api_ver="$(sed -nE 's/^#define LIBOBS_API_(MAJOR|MINOR|PATCH)_VER ([0-9]+).*/\2/p' "$SDK/libobs/obs-config.h" | paste -sd.)"
[ "$api_ver" = "${OBS_TAG%%-*}" ] || die "headers say libobs $api_ver, expected ${OBS_TAG%%-*}"

# --- 2b. FFmpeg headers: the obs-deps release OBS_TAG was built with ------
# CMakePresets.json of the tag: configurePresets "dependencies" ->
# vendor."obsproject.com/obs-studio".dependencies.prebuilt (version,
# baseUrl, hashes.windows-x64).
read -r DEPS_VERSION DEPS_BASE_URL DEPS_SHA256 < <(
  git -C "$OBS_SRC" show "$OBS_TAG:CMakePresets.json" | python3 -I -c '
import json, sys
presets = json.load(sys.stdin)["configurePresets"]
dep = next(p for p in presets if p.get("name") == "dependencies")
pre = dep["vendor"]["obsproject.com/obs-studio"]["dependencies"]["prebuilt"]
print(pre["version"], pre["baseUrl"], pre["hashes"]["windows-x64"])
') || die "no prebuilt obs-deps version in $OBS_TAG:CMakePresets.json"
[[ "$DEPS_VERSION" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "odd obs-deps version '$DEPS_VERSION'"
[[ "$DEPS_SHA256" =~ ^[0-9a-f]{64}$ ]] || die "odd obs-deps sha256 '$DEPS_SHA256'"
[ "$DEPS_BASE_URL" = "https://github.com/obsproject/obs-deps/releases/download" ] ||
  die "unexpected obs-deps base URL $DEPS_BASE_URL"
DEPS_ZIP="windows-deps-$DEPS_VERSION-x64.zip"
DEPS_URL="$DEPS_BASE_URL/$DEPS_VERSION/$DEPS_ZIP"
DEPS_DIR="$SWL_WIN_DIR/downloads/obs-deps-$DEPS_VERSION"
mkdir -p "$DEPS_DIR"
if [ -f "$DEPS_DIR/$DEPS_ZIP" ] && echo "$DEPS_SHA256  $DEPS_DIR/$DEPS_ZIP" | sha256sum -c --status; then
  log "obs-deps $DEPS_VERSION: $DEPS_DIR/$DEPS_ZIP (sha256 ok)"
else
  # The download dir holds only this zip (and its partial download).
  find "$DEPS_DIR" -mindepth 1 -maxdepth 1 ! -name "$DEPS_ZIP" ! -name "$DEPS_ZIP.part" -print -quit |
    grep -q . && die "$DEPS_DIR has other files; it must hold only $DEPS_ZIP"
  log "downloading $DEPS_URL"
  curl -fL --proto '=https' --tlsv1.2 --retry 3 -o "$DEPS_DIR/$DEPS_ZIP.part" "$DEPS_URL"
  if ! echo "$DEPS_SHA256  $DEPS_DIR/$DEPS_ZIP.part" | sha256sum -c --status; then
    rm -f "$DEPS_DIR/$DEPS_ZIP.part"
    die "sha256 mismatch for $DEPS_ZIP (expected $DEPS_SHA256)"
  fi
  mv "$DEPS_DIR/$DEPS_ZIP.part" "$DEPS_DIR/$DEPS_ZIP"
  log "obs-deps $DEPS_VERSION downloaded, sha256 ok: $DEPS_SHA256"
fi
FFMPEG="$BUILD_DIR/ffmpeg"
rm -rf "$FFMPEG"
mkdir -p "$FFMPEG"
unzip -q "$DEPS_DIR/$DEPS_ZIP" 'include/libavcodec/*' 'include/libavutil/*' 'include/libswresample/*' -d "$FFMPEG"
FFMPEG_INC="$FFMPEG/include"
avc_major="$(sed -nE 's/^#define LIBAVCODEC_VERSION_MAJOR +([0-9]+).*/\1/p' "$FFMPEG_INC/libavcodec/version_major.h")"
avu_major="$(sed -nE 's/^#define LIBAVUTIL_VERSION_MAJOR +([0-9]+).*/\1/p' "$FFMPEG_INC/libavutil/version.h")"
swr_major="$(sed -nE 's/^#define LIBSWRESAMPLE_VERSION_MAJOR +([0-9]+).*/\1/p' "$FFMPEG_INC/libswresample/version_major.h")"
[ -n "$avc_major" ] && [ -n "$avu_major" ] && [ -n "$swr_major" ] ||
  die "no LIBAVCODEC/LIBAVUTIL/LIBSWRESAMPLE_VERSION_MAJOR in the obs-deps headers"
ffmpeg_version="$(sed -nE 's/^#define FFMPEG_VERSION "([^"]+)".*/\1/p' "$FFMPEG_INC/libavutil/ffversion.h" 2>/dev/null || true)"
AVCODEC_DLL="avcodec-$avc_major.dll"
AVUTIL_DLL="avutil-$avu_major.dll"
SWRESAMPLE_DLL="swresample-$swr_major.dll"
for dll in "$AVCODEC_DLL" "$AVUTIL_DLL" "$SWRESAMPLE_DLL"; do
  if [ ! -f "$OBS_DIR/bin/64bit/$dll" ]; then
    have="$(cd "$OBS_DIR/bin/64bit" && ls avcodec-*.dll avutil-*.dll swresample-*.dll 2>/dev/null | paste -sd' ')"
    die "the obs-deps $DEPS_VERSION headers want $dll, but $OBS_DIR/bin/64bit has: ${have:-none}"
  fi
done
log "FFmpeg headers: obs-deps $DEPS_VERSION ($ffmpeg_version), libavcodec $avc_major, libavutil $avu_major, libswresample $swr_major -> $AVCODEC_DLL, $AVUTIL_DLL, $SWRESAMPLE_DLL"

# --- 3. import libraries for obs.dll and OBS's FFmpeg DLLs -------------------
# From the export tables of the installed DLLs, so they match exactly.
# objdump -p lists the names under "[Ordinal/Name Pointer] Table".
IMP="$BUILD_DIR/obs-import"
rm -rf "$IMP"
mkdir -p "$IMP"
# make_import_lib <dll path> <lib name> <minimum exports> <required symbol>
make_import_lib() {
  local dll="$1" lib="$2" min="$3" need="$4" name def n
  name="$(basename "$dll")"
  def="$IMP/${name%.dll}.def"
  {
    echo "LIBRARY $name"
    echo "EXPORTS"
    "${CROSS}objdump" -p "$dll" | awk '
      /^\[Ordinal\/Name Pointer\] Table/ { in_table = 1; next }
      in_table && /^[[:space:]]*$/ { in_table = 0 }
      in_table && /^[[:space:]]*\[ *[0-9]+\] / { print "  " $NF }'
  } >"$def"
  n="$(($(wc -l <"$def") - 2))"
  [ "$n" -gt "$min" ] || die "only $n exports read from $name"
  grep -qx "  $need" "$def" || die "$name export list has no $need"
  "${CROSS}dlltool" -d "$def" -D "$name" -l "$IMP/$lib"
  log "import lib: $n $name exports -> obs-import/$lib"
}
make_import_lib "$OBS_DLL" libobs.dll.a 100 blog
make_import_lib "$OBS_DIR/bin/64bit/obs-frontend-api.dll" libobs-frontend-api.dll.a 20 obs_frontend_get_streaming_output
make_import_lib "$OBS_DIR/bin/64bit/$AVCODEC_DLL" libavcodec.dll.a 50 avcodec_send_packet
make_import_lib "$OBS_DIR/bin/64bit/$AVUTIL_DLL" libavutil.dll.a 50 av_hwframe_transfer_data
make_import_lib "$OBS_DIR/bin/64bit/$SWRESAMPLE_DLL" libswresample.dll.a 10 swr_set_compensation

# --- 4. Rust core (crates/ffi staticlib) ------------------------------------
# libffi.a, like the system libffi: always linked by full path.
# Fat LTO: rustc emits one .text section per object for windows-gnu (no
# function sections), so ld --gc-sections cannot drop unused core code
# there; LTO does (1.5 MB -> ~0.5 MB, and fewer imported system DLLs).
CARGO_DIR="$BUILD_DIR/cargo"
NATIVE_LIBS_FILE="$BUILD_DIR/native-static-libs.txt"
core_features=()
shim_defs=()
if [ -n "${SWL_CORE_FEATURES:-}" ]; then
  # Tests only, e.g. fault-injection (SWIRL-130): never ship such a build.
  core_features=(--features "$SWL_CORE_FEATURES")
  log "core features: $SWL_CORE_FEATURES (test build: rebuild without SWL_CORE_FEATURES afterwards)"
  if [[ ",${SWL_CORE_FEATURES// /,}," == *",fault-injection,"* ]]; then
    shim_defs=(-DSWIRL_FAULT_INJECTION)
    log "C shim: SWIRL_FAULT_INJECTION (source settings fault_decode_stall_ms, SWIRL-103, fault_decode_delay_ms, SWIRL-190, and fault_present_delay_ms, SWIRL-177)"
  fi
fi
log "cargo: crates/ffi staticlib ($TARGET, release + fat LTO, -j $JOBS)"
(
  cd "$REPO_ROOT"
  CARGO_TARGET_DIR="$CARGO_DIR" CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
    cargo rustc --locked --release -p ffi --target "$TARGET" "${core_features[@]}" \
    --crate-type staticlib -j "$JOBS" -- --print "native-static-libs=$NATIVE_LIBS_FILE"
)
CORE_LIB="$CARGO_DIR/$TARGET/release/libffi.a"
[ -f "$CORE_LIB" ] || die "no $CORE_LIB"
[ -s "$NATIVE_LIBS_FILE" ] || die "rustc wrote no native-static-libs"
# (no trailing newline in the file, so read returns 1 at EOF)
read -r -a native_libs <"$NATIVE_LIBS_FILE" || [ "${#native_libs[@]}" -gt 0 ]
log "core native libs: ${native_libs[*]}"

# --- 4b. no phone-side code in the plugin (SWIRL-153) -----------------------
# The plugin is GPL-2.0-or-later and links only crates/ffi, feed-client,
# protocol and their dependencies. The phone side (crates/sender,
# crates/phone-ffi, jni and jni's own dependencies) must never be in it:
# checked in the dependency graph and in the staticlib's symbols (crate
# roots of Rust's v0 mangling, `Cs<hash>_<len><crate>`, legacy `_ZN`, and
# JNI exports).
phone_pkgs="$(cd "$REPO_ROOT" && cargo tree --locked -p ffi -e normal --target "$TARGET" "${core_features[@]}" \
  --prefix none -f '{p}' | awk '{ print $1 }' | grep -E '^(sender|phone-ffi|jni|jni-sys|cesu8|combine)$' | sort -u)" || true
[ -z "$phone_pkgs" ] || die "crates/ffi depends on phone-side crates: $(paste -sd' ' <<<"$phone_pkgs")"
phone_syms="$("${CROSS}nm" --defined-only "$CORE_LIB" 2>/dev/null | awk '{ print $NF }' |
  grep -E '^Java_|(Cs[0-9A-Za-z]*_|^_ZN)(6sender|9phone_ffi|3jni|7jni_sys|5cesu8|7combine)' | head -3)" || true
[ -z "$phone_syms" ] || die "$CORE_LIB has phone-side symbols, e.g. $(paste -sd' ' <<<"$phone_syms")"
log "core: no phone-side crates or symbols (sender, phone-ffi, jni)"

# --- 5. C shim + link ---------------------------------------------------------
OBJ="$BUILD_DIR/obj"
rm -rf "$OBJ"
mkdir -p "$OBJ"
# Helper objects of the shim; keep in step with PLUGIN_SOURCES in CMakeLists.txt.
helpers=(swirl-conn swirl-decode swirl-feeds swirl-media swirl-resample swirl-stats swirl-trace)
for src in plugin-main "${helpers[@]}"; do
  "${CROSS}gcc" -std=c11 -O2 -Wall -Wextra -Werror=format -ffunction-sections -fdata-sections \
    -isystem "$SDK/libobs" -isystem "$FFMPEG_INC" -I "$REPO_ROOT/crates/ffi/include" \
    -I "$PLUGIN_DIR/deps" -isystem "$FRONTEND_INC" \
    -DSWIRL_PLUGIN_VERSION="\"$PLUGIN_VERSION\"" "${shim_defs[@]}" \
    -c "$PLUGIN_DIR/src/$src.c" -o "$OBJ/$src.o"
done

# MinGW's EXPORT is visibility("default"), not dllexport, so without a .def
# ld would auto-export every global symbol, the Rust core's included. The
# .def exports what the Linux build exports (MODULE_EXPORT): the entry
# points libobs resolves with os_dlsym() (libobs/obs-module.c of OBS_TAG)
# that plugin-main.o defines. Its other globals come from OBS's macros
# (obs_current_module, obs_module_text, obs_module_lookup) and stay
# internal; any further global is a missing `static`. The helper objects
# ("${helpers[@]}") define only swirl_*
# functions for the shim; none of them is exported.
mapfile -t entry_points < <(sed -nE 's/.*os_dlsym\([^,]+, "(obs_module_[a-z_]+)"\).*/\1/p' "$SDK/libobs/obs-module.c" | sort -u)
[ "${#entry_points[@]}" -ge 5 ] || die "no module entry points found in libobs/obs-module.c"
mapfile -t shim_globals < <("${CROSS}nm" -g --defined-only "$OBJ/plugin-main.o" | awk '{ print $NF }' | sort)
shim_exports=()
for sym in "${shim_globals[@]}"; do
  if printf '%s\n' "${entry_points[@]}" | grep -qx "$sym"; then
    shim_exports+=("$sym")
  else
    case "$sym" in
      obs_current_module | obs_module_text | obs_module_lookup) ;;
      *) die "plugin-main.c defines a global that is no OBS entry point: $sym (make it static)" ;;
    esac
  fi
done
for sym in obs_module_load obs_module_unload obs_module_ver obs_module_set_pointer obs_module_set_locale; do
  printf '%s\n' "${shim_exports[@]}" | grep -qx "$sym" || die "plugin-main.o lacks $sym"
done
{
  echo "LIBRARY $MODULE.dll"
  echo "EXPORTS"
  printf '  %s\n' "${shim_exports[@]}"
} >"$OBJ/$MODULE.def"

DLL="$BUILD_DIR/$MODULE.dll"
# -static: libgcc and every other MinGW library statically (no
# libgcc_s_seh-1.dll / libwinpthread-1.dll); Windows system libraries and
# obs.dll stay import libraries. C only, so no libstdc++.
# .refptr.swirl_*: MinGW's COMDAT pointer to a swirl_* variable of another
# object (swirl_trace_enabled, read inline by swirl_trace_on), not a symbol
# of its own; the .def file keeps it out of the exports like the rest.
for obj in "${helpers[@]}"; do
  while read -r sym; do
    [[ "$sym" == swirl_* || "$sym" == .refptr.swirl_* ]] ||
      die "$obj.c defines a global that is not swirl_*: $sym (make it static)"
  done < <("${CROSS}nm" -g --defined-only "$OBJ/$obj.o" | awk '{ print $NF }')
done
helper_objs=("${helpers[@]/#/$OBJ/}")
"${CROSS}gcc" -shared -static -static-libgcc -s -o "$DLL" \
  "$OBJ/plugin-main.o" "${helper_objs[@]/%/.o}" \
  "$OBJ/$MODULE.def" \
  "$CORE_LIB" "$IMP/libobs.dll.a" "$IMP/libobs-frontend-api.dll.a" "$IMP/libavcodec.dll.a" "$IMP/libavutil.dll.a" "$IMP/libswresample.dll.a" \
  "${native_libs[@]}" \
  -Wl,--gc-sections -Wl,--no-undefined -Wl,--exclude-libs,ALL \
  -Wl,--dynamicbase -Wl,--nxcompat -Wl,--high-entropy-va

# --- 6. checks ----------------------------------------------------------------
dump="$("${CROSS}objdump" -p "$DLL")"
grep -q "^Magic.*PE32+" <<<"$dump" || grep -q "file format pei-x86-64" <<<"$dump" || die "$DLL is not PE32+ x86-64"

mapfile -t imports < <(sed -nE 's/^[[:space:]]*DLL Name: (.*)$/\1/p' <<<"$dump" | tr -d '\r')
log "imports: ${imports[*]}"
# Windows system DLLs only, plus obs.dll and OBS's own avcodec/avutil/
# swresample DLLs (exactly the major versions of the headers); anything
# else (libgcc_s_*, libwinpthread-1, libstdc++-6, ...) would have to ship
# next to the plugin.
system_dll_re='^(kernel32|ntdll|advapi32|user32|shell32|userenv|ws2_32|dbghelp|bcrypt|bcryptprimitives|msvcrt|ucrtbase|ole32|oleaut32|secur32|crypt32|api-ms-win-[a-z0-9-]+)\.dll$'
has_obs=0
has_frontend=0
has_avcodec=0
has_avutil=0
has_swresample=0
for dll in "${imports[@]}"; do
  lower="${dll,,}"
  if [ "$lower" = obs.dll ]; then
    has_obs=1
  elif [ "$lower" = obs-frontend-api.dll ]; then
    has_frontend=1
  elif [ "$lower" = "${AVCODEC_DLL,,}" ]; then
    has_avcodec=1
  elif [ "$lower" = "${AVUTIL_DLL,,}" ]; then
    has_avutil=1
  elif [ "$lower" = "${SWRESAMPLE_DLL,,}" ]; then
    has_swresample=1
  elif ! [[ "$lower" =~ $system_dll_re ]]; then
    die "$MODULE.dll imports $dll, which is not a Windows system DLL, obs.dll, $AVCODEC_DLL, $AVUTIL_DLL or $SWRESAMPLE_DLL"
  fi
done
[ "$has_obs" = 1 ] || die "$MODULE.dll does not import obs.dll"
[ "$has_frontend" = 1 ] || die "$MODULE.dll does not import obs-frontend-api.dll"
[ "$has_avcodec" = 1 ] && [ "$has_avutil" = 1 ] && [ "$has_swresample" = 1 ] ||
  die "$MODULE.dll does not import $AVCODEC_DLL, $AVUTIL_DLL and $SWRESAMPLE_DLL"

mapfile -t exports < <(awk '
    /^\[Ordinal\/Name Pointer\] Table/ { in_table = 1; next }
    in_table && /^[[:space:]]*$/ { in_table = 0 }
    in_table && /^[[:space:]]*\[ *[0-9]+\] / { print $NF }' <<<"$dump" | tr -d '\r' | sort)
log "exports: ${exports[*]}"
[ "${#exports[@]}" -gt 0 ] || die "$MODULE.dll exports nothing"
for sym in "${exports[@]}"; do
  [[ "$sym" == obs_module_* ]] || die "$MODULE.dll exports $sym (only obs_module_* allowed)"
done
[ "$(printf '%s\n' "${exports[@]}")" = "$(printf '%s\n' "${shim_exports[@]}")" ] ||
  die "exports differ from the .def"

# --- 7. install layouts ---------------------------------------------------
# OBS 32.1.1 (libobs/obs-windows.c): bundled/portable modules in
# <obs>/obs-plugins/64bit/<module>.dll, data in
# <obs>/data/obs-plugins/<module>/ (paths relative to bin/64bit).
# frontend/widgets/OBSBasic.cpp AddExtraModulePaths (not in portable mode):
# %ProgramData%/obs-studio/plugins/<module>/bin/64bit + .../data.
DIST="$BUILD_DIR/dist"
rm -rf "$DIST"
install -D -m 0644 "$DLL" "$DIST/portable/obs-plugins/64bit/$MODULE.dll"
install -d "$DIST/portable/data/obs-plugins/$MODULE"
cp -r "$PLUGIN_DIR/data/." "$DIST/portable/data/obs-plugins/$MODULE/"
install -D -m 0644 "$DLL" "$DIST/programdata/$MODULE/bin/64bit/$MODULE.dll"
install -d "$DIST/programdata/$MODULE/data"
cp -r "$PLUGIN_DIR/data/." "$DIST/programdata/$MODULE/data/"
# Licence (GPL-2.0-or-later) and notice next to the DLL in both layouts
# (SWIRL-153). Prefixed with the module name: obs-plugins/64bit is shared
# by every plugin of a portable OBS.
for dir in "$DIST/portable/obs-plugins/64bit" "$DIST/programdata/$MODULE/bin/64bit"; do
  install -m 0644 "$PLUGIN_DIR/LICENSE" "$dir/$MODULE-LICENSE.txt"
  install -m 0644 "$PLUGIN_DIR/NOTICE.md" "$dir/$MODULE-NOTICE.md"
done

size="$(stat -c %s "$DLL")"
log "built $DLL ($((size / 1024)) KB, plugin $PLUGIN_VERSION, libobs $OBS_TAG, FFmpeg $ffmpeg_version via $AVCODEC_DLL + $AVUTIL_DLL + $SWRESAMPLE_DLL)"
log "layouts: $DIST/portable, $DIST/programdata"
log "OK"
