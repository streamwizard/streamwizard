#!/usr/bin/env bash
# SWIRL-100: a portable OBS on the Windows host for testing the
# StreamWizard plugin, separate from the user's installed OBS. Version:
# OBS_VERSION (default 33.0.3; 32.1.1 also known, see windows-common.sh).
#
# Usage: scripts/obs-plugin/windows-portable-obs.sh <command>
#   setup          download the official zip (sha256-checked), unpack it to
#                  %USERPROFILE%\swl\obs-portable-<version>, mark it portable,
#                  seed its config if it has none, write the launcher
#                  "Start test OBS <version>.cmd" next to it
#   reset-config   delete the portable OBS's config and seed it again
#   install        copy the plugin from the Windows cross build
#                  (BUILD_DIR/dist/portable) into the portable OBS
#   paths          print the paths in use
#
#   SWL_WIN_DIR=<dir>  base dir on Windows (default %USERPROFILE%\swl, as a
#                      /mnt/<drive>/ path)
#
# Only writes under SWL_WIN_DIR. Never starts OBS (windows-load-test.sh
# does); refuses to change the portable OBS while it runs.
set -euo pipefail

SWL_LOG_TAG=portable-obs
# shellcheck source=scripts/obs-plugin/windows-common.sh
. "$(dirname "${BASH_SOURCE[0]}")/windows-common.sh"

usage() { sed -n '2,18p' "$0"; }

# Refuse while our portable obs64.exe runs (by its full path; any other
# OBS, the user's included, is not looked at beyond that).
require_not_running() {
  [ -f "$PORTABLE_EXE" ] || return 0
  swl_ps obs_process.ps1 -Action preflight -Exe "$(swl_winpath "$PORTABLE_EXE")" -Port "$SWL_WS_PORT" -CheckPortFree 0 ||
    swl_die "the portable OBS is running; close it first"
}

download() {
  local zip="$DOWNLOAD_DIR/$OBS_ZIP"
  mkdir -p "$DOWNLOAD_DIR"
  if [ -f "$zip" ] && echo "$OBS_ZIP_SHA256  $zip" | sha256sum -c --status; then
    swl_log "zip already downloaded and verified: $zip"
    return
  fi
  # The download dir holds only this zip (and its partial download).
  find "$DOWNLOAD_DIR" -mindepth 1 -maxdepth 1 ! -name "$OBS_ZIP" ! -name "$OBS_ZIP.part" -print -quit |
    grep -q . && swl_die "$DOWNLOAD_DIR has other files; it must hold only $OBS_ZIP"
  swl_log "downloading $OBS_ZIP_URL"
  curl -fL --proto '=https' --tlsv1.2 --retry 3 -o "$zip.part" "$OBS_ZIP_URL"
  if ! echo "$OBS_ZIP_SHA256  $zip.part" | sha256sum -c --status; then
    rm -f "$zip.part"
    swl_die "sha256 mismatch for $OBS_ZIP (expected $OBS_ZIP_SHA256)"
  fi
  mv "$zip.part" "$zip"
  swl_log "sha256 ok: $OBS_ZIP_SHA256"
}

unpack() {
  if [ -f "$PORTABLE_EXE" ]; then
    swl_log "portable OBS already unpacked: $PORTABLE_DIR"
    return
  fi
  local zip="$DOWNLOAD_DIR/$OBS_ZIP" tmp="$PORTABLE_DIR.unpack"
  command -v unzip >/dev/null 2>&1 || swl_die "unzip not found (apt install unzip)"
  [ ! -e "$PORTABLE_DIR" ] || swl_die "$PORTABLE_DIR exists but has no bin/64bit/obs64.exe; remove it"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  swl_log "unpacking to $PORTABLE_DIR (slow on /mnt/c)"
  unzip -q "$zip" -d "$tmp"
  # The zip has bin/, data/, obs-plugins/ at its root; accept one wrapping
  # directory too.
  local root="$tmp"
  if [ ! -f "$root/bin/64bit/obs64.exe" ]; then
    mapfile -t top < <(find "$tmp" -mindepth 1 -maxdepth 1)
    if [ "${#top[@]}" = 1 ] && [ -f "${top[0]}/bin/64bit/obs64.exe" ]; then
      root="${top[0]}"
    else
      swl_die "no bin/64bit/obs64.exe in $OBS_ZIP"
    fi
  fi
  mv "$root" "$PORTABLE_DIR"
  rm -rf "$tmp"
}

# Portable mode and no updater: frontend/obs-main.cpp (32.1.1) checks these
# files in the OBS root (BASE_PATH "../.." from bin/64bit); the load test
# also passes --portable and --disable-updater.
mark_portable() {
  : >"$PORTABLE_DIR/portable_mode.txt"
  : >"$PORTABLE_DIR/disable_updater.txt"
  : >"$PORTABLE_DIR/disable_missing_files_check.txt"
}

# Config in portable mode: <obs>/config/obs-studio (GetAppConfigPath,
# frontend/OBSApp.cpp). OBS 32.1.1:
# - user.ini [General] FirstRun=true: first run done, so no
#   auto-configuration wizard (OBSBasic::OBSInit) and no first-run audio
#   sources: the default scene is created without Desktop Audio and
#   Mic/Aux (CreateDefaultScene(!FirstRun)), so OBS opens no audio device
#   and monitors nothing.
# - global.ini [General]: LastVersion = LIBOBS_API_VER of 32.1.1 (no pre-31
#   migration, no update-check reset), EnableAutoUpdates=false,
#   InfoLastVersion/InfoIncrement so the What's New dialog has nothing new.
# - obs-websocket: enabled on SWL_WS_PORT, no auth, no first-load dialog.
seed_config() {
  local major minor patch
  IFS=. read -r major minor patch <<<"$OBS_VERSION"
  local api_ver=$(((major << 24) | (minor << 16) | patch))
  mkdir -p "$PORTABLE_CONFIG/plugin_config/obs-websocket"
  cat >"$PORTABLE_CONFIG/global.ini" <<EOF
[General]
LastVersion=$api_ver
EnableAutoUpdates=false
InfoLastVersion=$((api_ver << 16))
InfoIncrement=1000000
EOF
  cat >"$PORTABLE_CONFIG/user.ini" <<'EOF'
[General]
FirstRun=true
EOF
  cat >"$PORTABLE_CONFIG/plugin_config/obs-websocket/config.json" <<EOF
{
    "alerts_enabled": false,
    "auth_required": false,
    "first_load": false,
    "server_enabled": true,
    "server_password": "",
    "server_port": $SWL_WS_PORT
}
EOF
  swl_log "seeded config: $PORTABLE_CONFIG (obs-websocket on port $SWL_WS_PORT, no auth)"
}

cmd_setup() {
  require_not_running
  download
  unpack
  mark_portable
  if [ -f "$PORTABLE_CONFIG/user.ini" ]; then
    swl_log "config exists, kept (reset-config to seed it again)"
  else
    seed_config
  fi
  write_launcher
  swl_log "portable OBS ready: $(swl_winpath "$PORTABLE_EXE")"
}

# A double-click launcher for trying the plugin by hand: starts the portable
# OBS next to the installed one (--multi), in its own bin dir as OBS needs.
write_launcher() {
  local launcher="$SWL_WIN_DIR/Start test OBS $OBS_VERSION.cmd"
  printf '%s\r\n' \
    '@echo off' \
    'rem SWIRL-100: portable test OBS with the StreamWizard plugin (written by windows-portable-obs.sh)' \
    "cd /d \"%~dp0obs-portable-$OBS_VERSION\\bin\\64bit\"" \
    'start "" obs64.exe --portable --multi --disable-updater --disable-missing-files-check' \
    >"$launcher"
  swl_log "launcher: $(swl_winpath "$launcher")"
}

cmd_reset_config() {
  [ -f "$PORTABLE_EXE" ] || swl_die "no portable OBS yet (run setup)"
  require_not_running
  rm -rf "$PORTABLE_DIR/config"
  seed_config
}

# Bundled-plugin layout of OBS 32.1.1 on Windows (libobs/obs-windows.c,
# relative to bin/64bit): ../../obs-plugins/64bit/<module>.dll and
# ../../data/obs-plugins/<module>/. Portable OBS does not search
# %ProgramData%\obs-studio\plugins (AddExtraModulePaths returns early).
cmd_install() {
  [ -f "$PORTABLE_EXE" ] || swl_die "no portable OBS yet (run setup)"
  local src="$BUILD_DIR/dist/portable"
  [ -f "$src/obs-plugins/64bit/$MODULE.dll" ] ||
    swl_die "no $src/obs-plugins/64bit/$MODULE.dll (run windows-cross-build.sh)"
  require_not_running
  rm -f "$PORTABLE_DIR/obs-plugins/64bit/$MODULE.dll"
  rm -rf "$PORTABLE_DIR/data/obs-plugins/$MODULE"
  install -D -m 0644 "$src/obs-plugins/64bit/$MODULE.dll" "$PORTABLE_DIR/obs-plugins/64bit/$MODULE.dll"
  mkdir -p "$PORTABLE_DIR/data/obs-plugins/$MODULE"
  cp -r "$src/data/obs-plugins/$MODULE/." "$PORTABLE_DIR/data/obs-plugins/$MODULE/"
  swl_log "installed $MODULE.dll into $(swl_winpath "$PORTABLE_DIR")"
}

cmd_paths() {
  echo "SWL_WIN_DIR      $SWL_WIN_DIR"
  echo "download dir     $DOWNLOAD_DIR"
  echo "portable OBS     $PORTABLE_DIR"
  echo "obs64.exe        $(swl_winpath "$PORTABLE_EXE")"
  echo "config           $PORTABLE_CONFIG"
  echo "obs-websocket    ws://127.0.0.1:$SWL_WS_PORT"
}

case "${1:-}" in
  setup) cmd_setup ;;
  reset-config) cmd_reset_config ;;
  install) cmd_install ;;
  paths) cmd_paths ;;
  -h | --help | "") usage; [ -n "${1:-}" ] ;;
  *) echo "unknown command: $1" >&2; usage >&2; exit 2 ;;
esac
