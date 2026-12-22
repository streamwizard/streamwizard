# Shared settings for the Windows OBS plugin scripts (SWIRL-100). Sourced by
# windows-portable-obs.sh and windows-load-test.sh; not run on its own.
#
# Everything on Windows lives under SWL_WIN_DIR (default %USERPROFILE%\swl):
#   downloads/obs-<version>/   the official OBS zip (its own dir)
#   obs-portable-<version>/    the portable test OBS
#   test/                      PowerShell test scripts, copied there to run
# Nothing outside it is written.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MODULE=streamwizard-live

# Official OBS Windows x64 zip. Name and digest from the GitHub API:
# GET /repos/obsproject/obs-studio/releases/tags/<version>, assets[].digest.
# 33.0.3 is the default test OBS since SWIRL-211 (libobs has custom source
# icons from 32.2.0, so 32.1.1 has none); OBS_VERSION=32.1.1 selects the
# earlier one, which the measurements up to 2026-11-26 were made on. Each
# version is its own portable OBS; all use SWL_WS_PORT, so only one runs at
# a time.
OBS_VERSION="${OBS_VERSION:-33.0.3}"
case "$OBS_VERSION" in
  32.1.1) OBS_ZIP_SHA256=a4cc40a06d5a5dc158c792631b596a04b02d8fe99644a0f0bc3b12199dbce011 ;;
  33.0.3) OBS_ZIP_SHA256=18a68c325adbda6f6082d5281021a8d1e35a6432842800618e8690b71925c107 ;;
  *)
    echo "[${SWL_LOG_TAG:-win-obs}] FAIL: no zip digest for OBS_VERSION=$OBS_VERSION (add it to windows-common.sh)" >&2
    exit 1
    ;;
esac
OBS_ZIP="OBS-Studio-$OBS_VERSION-Windows-x64.zip"
OBS_ZIP_URL="https://github.com/obsproject/obs-studio/releases/download/$OBS_VERSION/$OBS_ZIP"

# obs-websocket port of the portable OBS. Not 4455: that is the user's OBS.
SWL_WS_PORT="${SWL_WS_PORT:-4466}"

BUILD_DIR="${BUILD_DIR:-$REPO_ROOT/plugins/obs/build-windows}"

swl_log() { echo "[${SWL_LOG_TAG:-win-obs}] $*"; }
swl_die() {
  echo "[${SWL_LOG_TAG:-win-obs}] FAIL: $*" >&2
  exit 1
}

command -v powershell.exe >/dev/null 2>&1 || swl_die "powershell.exe not found (run this in WSL)"
command -v wslpath >/dev/null 2>&1 || swl_die "wslpath not found (run this in WSL)"

if [ -z "${SWL_WIN_DIR:-}" ]; then
  _swl_profile="$(powershell.exe -NoProfile -NonInteractive -Command '[Environment]::GetFolderPath("UserProfile")' | tr -d '\r')"
  [ -n "$_swl_profile" ] || swl_die "could not read the Windows user profile dir"
  SWL_WIN_DIR="$(wslpath -u "$_swl_profile")/swl"
  unset _swl_profile
fi
case "$SWL_WIN_DIR" in
  /mnt/[a-z]/*) ;;
  *) swl_die "SWL_WIN_DIR must be on a Windows drive (/mnt/<drive>/...): $SWL_WIN_DIR" ;;
esac

PORTABLE_DIR="$SWL_WIN_DIR/obs-portable-$OBS_VERSION"
DOWNLOAD_DIR="$SWL_WIN_DIR/downloads/obs-$OBS_VERSION"
WIN_TEST_DIR="$SWL_WIN_DIR/test"
PORTABLE_EXE="$PORTABLE_DIR/bin/64bit/obs64.exe"
PORTABLE_CONFIG="$PORTABLE_DIR/config/obs-studio"

# Windows path (C:\...) of a /mnt/<drive>/ path.
swl_winpath() { wslpath -w "$1"; }

# Runs one of the PowerShell scripts from plugins/obs/windows/test,
# copied to WIN_TEST_DIR first (Windows PowerShell does not run scripts
# from \\wsl.localhost reliably). CR is stripped from its output.
swl_ps() {
  local script="$1"
  local -a st=(1)
  shift
  mkdir -p "$WIN_TEST_DIR"
  install -m 0644 "$REPO_ROOT/plugins/obs/windows/test/$script" "$WIN_TEST_DIR/$script"
  # PowerShell's exit status, whether or not the caller set pipefail.
  {
    (
      cd "$WIN_TEST_DIR"
      powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
        -File "$(swl_winpath "$WIN_TEST_DIR/$script")" "$@"
    ) | tr -d '\r'
    st=("${PIPESTATUS[@]}")
  } || true
  return "${st[0]}"
}
