# shellcheck shell=bash
# SWIRL-299: an own Android emulator per test rig. Sourced by rig.sh (it
# uses rig.sh's ID, RIG_DIR, compose, ensure_user, phone_creds, ts_check);
# run it as `scripts/dev/rig.sh [--id <id>] emu <command>`:
#   up       start this rig's emulator on Windows (the rig AVD
#            irl_pixel_36_rig, always -read-only, with a window) on the
#            first free even console port of 5556..5584 and wait for boot
#            (a cold boot: up to 300 s). Idempotent. Refuses when
#            SWL_RIG_EMU_MAX (default 1) rig emulators already run (names
#            them) or Windows has < SWL_RIG_EMU_MIN_FREE_GB (default 4) GB
#            free RAM. emulator-5554 is the shared emulator: never used here
#   install  build the debug APK, install it, grant camera/mic, adb reverse
#            54321 (local Supabase) and 8080 (rest-api), write the ingest
#            override 10.0.2.2:<this rig's host port of 7100>, launch
#   login    sign the rig user in with the debug login token field: a
#            fresh one-use magic-link token hash (rig-user.py
#            --login-token-fd, Auth admin generate_link) typed through adb's
#            stdin, never an argv or a log
#   serial   print emulator-<port>
#   down     kill this rig's emulator and remove its record (rig.sh down
#            does this too)
#   smoke [--down]  rig up (when not), user, emu up, install, login, Stream
#            test with the software encoder, start, a 10 s SRT pull of the
#            rig's output, stop. PASS when the ingest logged `session
#            started` and `SRT output: caller connected` for the app's
#            session and the pull got >= 100000 bytes of clean MPEG-TS with a
#            PAT and >= 150 video PES starts. Exit 0 on PASS, 1 on FAIL.
#            Leaves the rig and emulator up unless --down (then rig.sh down)
#
# Record: infra/docker/rig/.secrets/<id>/emu/port (0600, dir 0700) holds
# "<port> <nonce>". Once the emulator it started has booted, `up` writes the
# nonce to /data/local/tmp/swl-rig-nonce on it (-prop does not reach
# getprop on API 36); before this rig uses, reuses or kills
# emulator-<port> it checks that file holds its nonce. Another value: not ours (the
# record is dropped, nothing is killed). A record is live while adb lists its
# serial, or for 10 min after it was written (still booting). The port pick
# and the cap count every live record of every worktree (git worktree list)
# plus any emulator in 5556..5584 that adb lists without a record, under a
# flock in the git common dir; the dead records of the picked port are
# removed there. RAM: SWL_RIG_EMU_MIN_FREE_GB plus 2 GB per other emulator
# still in its boot window. Every adb call names this rig's serial (-s);
# only `adb devices` is unscoped. The S24 and emulator-5554 are never
# touched.
#
# Known limit: a second `generate_link` for the rig user (rig.sh phone or
# smoke, local-fake-phone-auth.py) between `login` making its token and the
# app redeeming it voids that token; `login` then fails and a rerun works.
#
# Env: SWIRL_WIN_SDK (Windows SDK dir as a WSL path, default
# %LOCALAPPDATA%/Android/Sdk), SWL_RIG_EMU_AVD, SWL_RIG_EMU_MAX,
# SWL_RIG_EMU_MIN_FREE_GB, SWL_RIG_EMU_ARGS (extra emulator flags for `up`,
# e.g. "-camera-front emulated": the rig AVD has no front camera). Test hooks: SWL_RIG_EMU_ROOTS (secrets roots to
# scan for records, ':'-separated, instead of every worktree's),
# SWL_RIG_EMU_LOCK_DIR (instead of the git common dir).

# The rig AVD: -read-only instances of it run side by side. irl_pixel_36
# (emulator-5554) is for manual use and keeps its state: never started from here.
EMU_AVD="${SWL_RIG_EMU_AVD:-irl_pixel_36_rig}"
[ "$EMU_AVD" != irl_pixel_36 ] || die "SWL_RIG_EMU_AVD: irl_pixel_36 is the AVD for manual use (emulator-5554), not a rig AVD"
EMU_PKG=com.streamwizard.irl
EMU_DIR="$RIG_DIR/emu"
EMU_RECORD="$EMU_DIR/port"
EMU_FIRST_PORT=5556
EMU_LAST_PORT=5584
EMU_ANDROID_DIR="$REPO_ROOT/mobile/android"
EMU_APK="$EMU_ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
EMU_ADB=""
EMU_EMULATOR=""
EMU_SERIAL=""
EMU_NONCE=""
EMU_BOOT_WINDOW=600
# The nonce marker on the device (shell-writable, gone with the -read-only
# instance). `-prop swl.rig.nonce=` does not reach getprop on API 36.
EMU_MARK=/data/local/tmp/swl-rig-nonce

emu_tools() {
  [ -z "$EMU_ADB" ] || return 0
  local sdk="${SWIRL_WIN_SDK:-}" lad
  if [ -z "$sdk" ]; then
    lad="$(cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')" || die "cmd.exe failed (set SWIRL_WIN_SDK)"
    sdk="$(wslpath "$lad" 2>/dev/null)/Android/Sdk" || die "wslpath failed (set SWIRL_WIN_SDK)"
  fi
  EMU_ADB="$sdk/platform-tools/adb.exe"
  EMU_EMULATOR="$sdk/emulator/emulator.exe"
  [ -x "$EMU_ADB" ] || die "Windows adb not found at $EMU_ADB (set SWIRL_WIN_SDK)"
}

# emu_listed: the serials adb lists (the one unscoped, read-only adb call).
emu_listed() { "$EMU_ADB" devices | tr -d '\r' | awk 'NR > 1 && NF >= 2 { print $1 }'; }

# emu_listed_checked: emu_listed, but an adb failure dies, and a list that
# lacks the serial of any record is asked again once after 2 s (an adb
# server restart lists devices one by one; that must not look like "gone").
emu_listed_checked() {
  local l
  local f p missing=0
  l="$(emu_listed)" || die "adb devices failed"
  while read -r f; do
    [ -n "$f" ] || continue
    p=""
    read -r p _ <"$f" 2>/dev/null || true
    if emu_in_range "$p" && ! grep -qx "emulator-$p" <<<"$l"; then missing=1; fi
  done < <(emu_record_files)
  if [ "$missing" = 1 ]; then
    sleep 2
    l="$(emu_listed)" || die "adb devices failed"
  fi
  printf '%s\n' "$l"
}

# emu_is_listed <serial> (no pipe into grep -q: SIGPIPE under pipefail).
emu_is_listed() {
  local l
  l="$(emu_listed_checked)" || exit 1
  grep -qx -- "$1" <<<"$l"
}

emu_in_range() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge "$EMU_FIRST_PORT" ] && [ "$1" -le "$EMU_LAST_PORT" ]; }

# emu_adb <args...>: adb on this rig's emulator only.
emu_adb() {
  [[ "$EMU_SERIAL" =~ ^emulator-([0-9]+)$ ]] || die "no rig emulator serial"
  emu_in_range "${BASH_REMATCH[1]}" || die "refusing adb on $EMU_SERIAL (not a rig port)"
  "$EMU_ADB" -s "$EMU_SERIAL" "$@" | tr -d '\r'
}

# emu_read_record: sets EMU_SERIAL and EMU_NONCE from this rig's record; 1
# when none. A malformed record or one outside the rig ports is removed.
emu_read_record() {
  local p="" n=""
  [ -f "$EMU_RECORD" ] || return 1
  read -r p n <"$EMU_RECORD" 2>/dev/null || true
  if ! emu_in_range "$p" || ! [[ "$n" =~ ^[0-9a-f]{16,}$ ]]; then
    rm -f "$EMU_RECORD"
    log "removed a malformed emulator record"
    return 1
  fi
  EMU_SERIAL="emulator-$p"
  EMU_NONCE="$n"
}

emu_record_age() { echo $(($(date +%s) - $(stat -c %Y "$1" 2>/dev/null || echo 0))); }

# emu_owner: "ours", "other" (a different nonce), "unmarked" (answers, no
# marker) or "noanswer" (adb shell failed: offline, booting, not listed).
# noanswer never counts as gone.
emu_owner() {
  local got
  got="$(emu_adb shell "cat $EMU_MARK 2>/dev/null || echo NOMARK" 2>/dev/null)" || got=""
  case "$got" in
    "") echo noanswer ;;
    NOMARK) echo unmarked ;;
    "$EMU_NONCE") echo ours ;;
    *) echo other ;;
  esac
}

emu_log_error() { grep -q '^ERROR' "$EMU_DIR/emulator.log" 2>/dev/null; }

# emu_adoptable: an unmarked emulator on our port is the one this rig started
# only while our record is in its boot window, our start logged no ERROR
# (a lost start means someone else holds the port), and its console names
# the rig AVD (Android Studio or emu.sh land on other AVDs).
emu_adoptable() {
  local avd
  [ "$(emu_record_age "$EMU_RECORD")" -lt "$EMU_BOOT_WINDOW" ] || return 1
  emu_log_error && return 1
  avd="$(emu_adb emu avd name 2>/dev/null | sed -n 1p)" || avd=""
  # 2 = the console gave no answer (yet): not proof of a foreign emulator.
  [ -n "$avd" ] || return 2
  [ "$avd" = "$EMU_AVD" ]
}

emu_booted() {
  [ "$(emu_owner)" = ours ] && [ "$(emu_adb shell getprop sys.boot_completed 2>/dev/null)" = 1 ]
}

# emu_drop_foreign: emulator-<port> answers with another nonce: not ours.
emu_drop_foreign() {
  rm -f "$EMU_RECORD"
  log "$EMU_SERIAL is not this rig's emulator (another nonce): dropped the record, killed nothing"
}

emu_need_up() {
  emu_tools
  emu_read_record && emu_booted || die "this rig's emulator is not up (rig.sh emu up)"
}

# emu_record_files: the emu/port record of every rig of every worktree.
emu_record_files() {
  local roots=() wt r f
  if [ -n "${SWL_RIG_EMU_ROOTS:-}" ]; then
    IFS=: read -r -a roots <<<"$SWL_RIG_EMU_ROOTS"
  else
    roots=("$SECRETS_ROOT")
    while read -r wt; do
      [ -z "$wt" ] || roots+=("$wt/infra/docker/rig/.secrets")
    done < <(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p')
  fi
  for r in "${roots[@]}"; do
    for f in "$r"/*/emu/port; do
      [ -f "$f" ] && echo "$f"
    done
  done | sort -u
}

# emu_claims <listed serials>: "<port> <rig id> <booting 0|1>" of every live
# record but this rig's.
emu_claims() {
  local listed="$1" f p n m now booting
  now="$(date +%s)"
  while read -r f; do
    [ -n "$f" ] || continue
    [ "$f" -ef "$EMU_RECORD" ] && continue
    p=""
    read -r p n <"$f" 2>/dev/null || true
    emu_in_range "$p" || continue
    # The record can go away mid-scan.
    m="$(stat -c %Y "$f" 2>/dev/null)" || continue
    booting=0
    [ $((now - m)) -lt "$EMU_BOOT_WINDOW" ] && booting=1
    if grep -qx "emulator-$p" <<<"$listed" || [ "$booting" = 1 ]; then
      echo "$p $(basename "$(dirname "$(dirname "$f")")") $booting"
    fi
  done < <(emu_record_files)
}

# emu_check_ram <other booting emulators>
emu_check_ram() {
  local min="${SWL_RIG_EMU_MIN_FREE_GB:-4}" kb want
  [[ "$min" =~ ^[0-9]+$ ]] || die "SWL_RIG_EMU_MIN_FREE_GB must be a whole number"
  # A booting emulator has not taken its RAM yet.
  want=$((min + 2 * $1))
  kb="$(powershell.exe -NoProfile -Command '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory' 2>/dev/null | tr -d '\r ')"
  [[ "$kb" =~ ^[0-9]+$ ]] || die "could not read Windows free RAM"
  [ "$kb" -ge $((want * 1024 * 1024)) ] ||
    die "Windows has $((kb / 1024)) MB free RAM, want >= $want GB ($min GB, SWL_RIG_EMU_MIN_FREE_GB, + 2 GB for each of $1 emulators still booting)"
}

# emu_pick_and_start: run under the emulator flock. Picks a port, removes the
# dead records of that port, writes this rig's record, starts the emulator.
emu_pick_and_start() {
  local max="${SWL_RIG_EMU_MAX:-1}" listed claims holders n p f q booting
  [[ "$max" =~ ^[0-9]+$ ]] || die "SWL_RIG_EMU_MAX must be a whole number"
  listed="$(emu_listed_checked)" || exit 1
  claims="$(emu_claims "$listed")"
  # Rig-range emulators that adb lists without any record count too.
  for p in $(seq "$EMU_FIRST_PORT" 2 "$EMU_LAST_PORT"); do
    if grep -qx "emulator-$p" <<<"$listed" && ! grep -q "^$p " <<<"$claims"; then
      claims+=$'\n'"$p (no-rig-record) 0"
    fi
  done
  claims="$(sed '/^$/d' <<<"$claims")"
  n="$(grep -c . <<<"$claims" || true)"
  if [ "$n" -ge "$max" ]; then
    holders="$(awk '{ printf "%semulator-%s (rig %s)", sep, $1, $2; sep = ", " }' <<<"$claims")"
    die "already $n rig emulators (max $max, SWL_RIG_EMU_MAX): $holders; wait, or ask that session to run rig.sh emu down"
  fi
  booting="$(awk '$3 == 1' <<<"$claims" | grep -c . || true)"
  emu_check_ram "$booting"
  local port=""
  for p in $(seq "$EMU_FIRST_PORT" 2 "$EMU_LAST_PORT"); do
    grep -qx "emulator-$p" <<<"$listed" && continue
    grep -q "^$p " <<<"$claims" && continue
    port="$p"
    break
  done
  [ -n "$port" ] || die "no free emulator port in $EMU_FIRST_PORT..$EMU_LAST_PORT"
  # Every other record of this port is dead (not listed, past its boot
  # window): it must not make its rig think the new emulator is its own.
  while read -r f; do
    [ -n "$f" ] || continue
    q=""
    read -r q _ <"$f" 2>/dev/null || true
    if [ "$q" = "$port" ]; then
      rm -f "$f"
      log "removed the dead record $f of emulator-$port"
    fi
  done < <(emu_record_files)
  mkdir -p "$EMU_DIR"
  chmod 0700 "$SECRETS_ROOT" "$RIG_DIR" "$EMU_DIR"
  EMU_NONCE="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
  (umask 077 && echo "$port $EMU_NONCE" >"$EMU_RECORD")
  log "starting $EMU_AVD as emulator-$port (-read-only, window on Windows; a cold boot, up to 300 s; log: $EMU_DIR/emulator.log)"
  # Detached in its own session (setsid) so it outlives this shell and a
  # killed caller's process group; no fd of ours (the caller's stdout pipe,
  # the flock on 9) stays open in it.
  (cd /tmp && setsid nohup "$EMU_EMULATOR" -avd "$EMU_AVD" -read-only -port "$port" -gpu host -cores 2 -memory 2048 ${SWL_RIG_EMU_ARGS:-} \
    </dev/null >"$EMU_DIR/emulator.log" 2>&1 9>&- &) </dev/null >/dev/null 2>&1 9>&-
}

emu_lock_file() {
  local dir="${SWL_RIG_EMU_LOCK_DIR:-}"
  if [ -z "$dir" ]; then
    dir="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ||
      die "no git common dir for the emulator lock"
  fi
  printf '%s/swl-rig-emu.lock' "$dir"
}

emu_up() {
  emu_tools
  local start=1
  if emu_read_record; then
    if emu_is_listed "$EMU_SERIAL"; then
      case "$(emu_owner)" in
        ours) start=0 ;;
        other) emu_drop_foreign ;;
        noanswer) die "$EMU_SERIAL is listed but does not answer (offline?): record kept; retry" ;;
        unmarked)
          # Ours still booting only if it passes emu_adoptable below; an old
          # unmarked one is not ours (left running, never killed).
          if [ "$(emu_record_age "$EMU_RECORD")" -lt "$EMU_BOOT_WINDOW" ]; then start=0; else rm -f "$EMU_RECORD"; fi
          ;;
      esac
    elif [ "$(emu_record_age "$EMU_RECORD")" -lt "$EMU_BOOT_WINDOW" ]; then
      # Not listed yet, within the boot window: ours is starting. No second start.
      start=0
    else
      rm -f "$EMU_RECORD"
    fi
  fi
  if [ "$start" = 0 ] && emu_booted; then
    log "emulator $EMU_SERIAL of $PROJECT is already up"
    return 0
  fi
  if [ "$start" = 1 ]; then
    (
      flock -w 120 9 || die "the emulator lock stayed busy for 120 s"
      # A concurrent `emu up` of this rig may have started one meanwhile.
      if emu_read_record && [ "$(emu_record_age "$EMU_RECORD")" -lt "$EMU_BOOT_WINDOW" ]; then exit 0; fi
      emu_pick_and_start
    ) 9>"$(emu_lock_file)"
    emu_read_record || die "no emulator record after start"
  fi
  local i
  for i in $(seq 1 150); do
    # Before any marking: an ERROR means our start lost (port taken).
    if emu_log_error; then
      grep '^ERROR' "$EMU_DIR/emulator.log" | tail -n 3 >&2
      if emu_is_listed "$EMU_SERIAL"; then
        [ "$(emu_owner)" = ours ] ||
          die "emulator $EMU_SERIAL logged an ERROR and $EMU_SERIAL is not marked ours: nothing killed, record kept (rig.sh emu down to clean up)"
        emu_adb emu kill >/dev/null || true
      fi
      rm -f "$EMU_RECORD"
      die "emulator $EMU_SERIAL did not start"
    fi
    case "$(emu_owner)" in
      unmarked)
        if [ "$(emu_adb shell getprop sys.boot_completed 2>/dev/null)" = 1 ]; then
          local adopt=0
          emu_adoptable || adopt=$?
          # No console answer yet: keep the record, ask again next pass.
          if [ "$adopt" = 2 ]; then sleep 2; continue; fi
          [ "$adopt" = 0 ] || {
            rm -f "$EMU_RECORD"
            die "$EMU_SERIAL is not this rig's emulator (unmarked, not $EMU_AVD or past the boot window): record dropped, nothing killed"
          }
          emu_adb shell "echo $EMU_NONCE > $EMU_MARK" >/dev/null
          [ "$(emu_owner)" = ours ] || die "could not mark $EMU_SERIAL with this rig's nonce"
          continue
        fi ;;
      other) emu_drop_foreign; die "emulator-${EMU_SERIAL#emulator-} answers with another rig's nonce" ;;
      ours) if [ "$(emu_adb shell getprop sys.boot_completed 2>/dev/null)" = 1 ]; then
        log "emulator $EMU_SERIAL booted"
        return 0
      fi ;;
    esac
    sleep 2
  done
  tail -n 5 "$EMU_DIR/emulator.log" 2>/dev/null >&2 || true
  die "emulator $EMU_SERIAL did not boot in 300 s (record kept; rig.sh emu down to clean up)"
}

emu_down() {
  emu_read_record || return 0
  emu_tools
  if emu_is_listed "$EMU_SERIAL"; then
    case "$(emu_owner)" in
      other) emu_drop_foreign; return 0 ;;
      noanswer) die "$EMU_SERIAL does not answer (offline?): nothing killed, record kept; retry" ;;
      unmarked)
        # Kill an unmarked one only when it is provably the one we started.
        emu_adoptable ||
          die "$EMU_SERIAL is unmarked and not provably this rig's (AVD, ERROR in our log, or past the boot window): nothing killed, record kept"
        ;;
    esac
    emu_adb emu kill >/dev/null || true
    local i
    for i in $(seq 1 30); do
      emu_is_listed "$EMU_SERIAL" || break
      sleep 1
    done
    emu_is_listed "$EMU_SERIAL" && die "$EMU_SERIAL is still listed 30 s after emu kill (record kept)"
    log "killed emulator $EMU_SERIAL"
  elif [ "$(emu_record_age "$EMU_RECORD")" -lt "$EMU_BOOT_WINDOW" ]; then
    # emu up treats this as "still starting": it may show up any moment.
    die "$EMU_SERIAL is still starting (not listed yet): record kept; retry"
  fi
  rm -f "$EMU_RECORD"
}

# emu_phone_port: this rig's host port of the ingest's UDP 7100.
emu_phone_port() {
  local addr
  addr="$(compose port --protocol udp ingest 7100 2>/dev/null || true)"
  [[ "$addr" =~ :([0-9]+)$ ]] || die "$PROJECT has no published 7100 (rig.sh up)"
  echo "${BASH_REMATCH[1]}"
}

emu_install() {
  emu_need_up
  running || die "$PROJECT is not up (rig.sh up): the app needs its ingest port"
  local props="$EMU_ANDROID_DIR/local.properties" main
  if [ ! -f "$props" ]; then
    main="$(git -C "$REPO_ROOT" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')"
    [ -f "$main/mobile/android/local.properties" ] || die "no $props (and none in the main worktree)"
    cp -p "$main/mobile/android/local.properties" "$props"
    log "copied local.properties from the main worktree"
  fi
  log "building the debug APK"
  (cd "$EMU_ANDROID_DIR" && ./gradlew -q assembleDebug)
  emu_adb install -r "$(wslpath -w "$EMU_APK")" | tail -n 1
  local perm
  for perm in CAMERA RECORD_AUDIO POST_NOTIFICATIONS; do
    emu_adb shell pm grant "$EMU_PKG" "android.permission.$perm" >/dev/null 2>&1 || true
  done
  emu_adb reverse tcp:54321 tcp:54321 >/dev/null
  emu_adb reverse tcp:8080 tcp:8080 >/dev/null
  local ingest prefs
  ingest="10.0.2.2:$(emu_phone_port)"
  # DevIngestOverride's SharedPreferences file (the app is stopped by install).
  prefs="$(printf '%s\n' "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" \
    '<map>' "    <string name=\"ingest\">$ingest</string>" '</map>' | base64 -w0)"
  emu_adb shell "run-as $EMU_PKG sh -c 'mkdir -p shared_prefs && echo $prefs | base64 -d > shared_prefs/dev_ingest_override.xml'"
  emu_adb shell "run-as $EMU_PKG cat shared_prefs/dev_ingest_override.xml" | grep -F "$ingest" >/dev/null ||
    die "could not write the ingest override into the app"
  emu_adb shell am start -n "$EMU_PKG/.MainActivity" >/dev/null
  log "installed and launched on $EMU_SERIAL, ingest override $ingest"
}

# --- driving the UI (uiautomator dump, labels, no fixed coordinates) ------

EMU_UI="$EMU_DIR/ui.xml"

emu_dump() {
  emu_adb shell uiautomator dump /sdcard/swl-ui.xml >/dev/null 2>&1 || return 1
  emu_adb exec-out cat /sdcard/swl-ui.xml >"$EMU_UI"
}

# emu_find <mode> <label>: from the last dump, "x y" of the node whose text or
# content-desc is <label> (mode node), or "x y checked" of the switch in the
# same row (mode switch). Exit 1 when not on screen.
emu_find() {
  python3 -I - "$EMU_UI" "$1" "$2" <<'PY'
import re
import sys
import xml.etree.ElementTree as ET

try:
    nodes = list(ET.parse(sys.argv[1]).getroot().iter("node"))
except (ET.ParseError, OSError):
    sys.exit(1)
mode, want = sys.argv[2], sys.argv[3]


def box(n):
    return [int(v) for v in re.findall(r"\d+", n.get("bounds", ""))]


if mode == "edit":
    # The text of the want-th EditText (a masked field shows only dots).
    edits = [n for n in nodes if n.get("class") == "android.widget.EditText"]
    if int(want) >= len(edits):
        sys.exit(1)
    print(edits[int(want)].get("text", ""))
    sys.exit(0)
if mode == "scroll":
    # "x1 y1 x2 y2" of the largest scrollable node, else of the whole screen
    # (the dump is in the current rotation; Stream test is landscape).
    boxes = [box(n) for n in nodes if n.get("scrollable") == "true"] or [box(n) for n in nodes[:1]]
    boxes = [b for b in boxes if len(b) == 4]
    if not boxes:
        sys.exit(1)
    print(*max(boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1])))
    sys.exit(0)

hits = [n for n in nodes if want in (n.get("text"), n.get("content-desc")) and len(box(n)) == 4]
if not hits:
    sys.exit(1)
x1, y1, x2, y2 = box(hits[0])
if mode == "switch":
    cy = (y1 + y2) // 2
    for n in nodes:
        b = box(n)
        if n.get("checkable") == "true" and len(b) == 4 and b[1] <= cy <= b[3]:
            print((b[0] + b[2]) // 2, (b[1] + b[3]) // 2, n.get("checked"))
            sys.exit(0)
    sys.exit(1)
print((x1 + x2) // 2, (y1 + y2) // 2)
PY
}

# emu_wait_for <seconds> <label...>: dump until one of the labels shows;
# prints that label. Exit 1 on timeout.
emu_wait_for() {
  local secs="$1" i l
  shift
  for i in $(seq 1 "$secs"); do
    if emu_dump; then
      for l in "$@"; do
        if emu_find node "$l" >/dev/null; then
          echo "$l"
          return 0
        fi
      done
    fi
    sleep 1
  done
  return 1
}

# emu_scroll: one swipe up inside the largest scrollable area of the last
# dump (in the screen's current rotation).
emu_scroll() {
  local x1 y1 x2 y2
  read -r x1 y1 x2 y2 < <(emu_find scroll -) || die "no scrollable area on the emulator screen"
  emu_adb shell input swipe $(((x1 + x2) / 2)) $((y1 + (y2 - y1) * 3 / 4)) $(((x1 + x2) / 2)) $((y1 + (y2 - y1) / 4)) 300
  sleep 1
}

# emu_tap <label>: tap the node with that label, scrolling down to find it.
emu_tap() {
  local i xy
  for i in 1 2 3 4 5 6; do
    if emu_dump && xy="$(emu_find node "$1")"; then
      # shellcheck disable=SC2086
      emu_adb shell input tap $xy
      sleep 1
      return 0
    fi
    emu_scroll
  done
  die "'$1' is not on the emulator screen"
}

# emu_type: types stdin's first line into the focused field. The text goes
# through adb's stdin, not an argv (a login token or stream key).
emu_type() {
  { set +x; } 2>/dev/null # never trace a token or stream key
  local v=""
  IFS= read -r v || [ -n "$v" ] || die "emu_type: nothing to type"
  [[ "$v" =~ ^[A-Za-z0-9@._-]+$ ]] || die "emu_type: only [A-Za-z0-9@._-] can be typed"
  # Ctrl+A (113 29), Del first: the field may hold an earlier run's text.
  emu_adb shell input keycombination 113 29
  emu_adb shell input keyevent KEYCODE_DEL
  printf 'input text %s\nexit\n' "$v" | "$EMU_ADB" -s "$EMU_SERIAL" shell >/dev/null
  v=""
}

# emu_hide_ime: KEYCODE_BACK, only while the keyboard shows (else it would
# leave the screen).
emu_hide_ime() {
  # >/dev/null, not -q: grep -q exiting early is SIGPIPE (141) under pipefail.
  if emu_adb shell dumpsys input_method | grep 'mInputShown=true' >/dev/null; then
    emu_adb shell input keyevent KEYCODE_BACK
    sleep 1
  fi
}

emu_login() {
  { set +x; } 2>/dev/null # never trace the login token
  emu_need_up
  emu_adb shell am start -n "$EMU_PKG/.MainActivity" >/dev/null
  local seen
  seen="$(emu_wait_for 60 "Login token (debug)" "Settings")" || die "neither the login nor the home screen showed"
  if [ "$seen" = Settings ]; then
    log "the app on $EMU_SERIAL is already signed in"
    return 0
  fi
  ensure_user >/dev/null
  # A fresh one-use magic-link token hash, only through an fd and a pipe.
  local token got
  token="$(flock "$RIG_DIR/.user.lock" python3 -I "$RIG_USER" --name "$USER_NAME" --login-token-fd 3 3>&1 >/dev/null)" ||
    die "no login token for $USER_NAME"
  emu_tap "Login token (debug)"
  printf '%s\n' "$token" | emu_type
  emu_hide_ime
  # The field must hold the token exactly once. It shows only dots: only
  # their count is compared.
  emu_dump || die "no UI dump"
  got="$(emu_find edit 0)" || die "no login token field"
  [ "${#got}" = "${#token}" ] || die "the login token field holds ${#got} characters, want ${#token}"
  token=""
  got=""
  emu_tap "Sign in with token (debug)"
  # Only Settings ends the wait: an earlier attempt's error can still show.
  if ! emu_wait_for 30 Settings >/dev/null; then
    emu_find node "Token sign-in failed." >/dev/null && die "the app says: Token sign-in failed."
    die "no home screen after the token sign-in"
  fi
  log "signed in as $USER_NAME on $EMU_SERIAL"
}

# emu_open_stream_test: from home, Settings -> Account tab -> Stream test.
# The Account tab is off screen in the tab row since the Overlays tab
# (SWIRL-62): the row is swiped sideways, along a tab that shows, until it is there.
emu_open_stream_test() {
  emu_tap Settings
  local i tab x1 y1 x2 y2
  for i in 1 2 3 4; do
    emu_dump || die "no UI dump"
    emu_find node Account >/dev/null && break
    tab="$(emu_find node Overlays || emu_find node Video)" || die "no settings tab row on the emulator screen"
    read -r x1 y1 x2 y2 < <(emu_find scroll -) || die "no scrollable area on the emulator screen"
    emu_adb shell input swipe $((x1 + (x2 - x1) * 3 / 4)) "${tab#* }" $((x1 + (x2 - x1) / 4)) "${tab#* }" 300
    sleep 1
  done
  emu_tap Account
  emu_tap "Stream test"
  emu_wait_for 20 "Stream key" >/dev/null || die "the Stream test screen did not show"
}

emu_stop_stream() {
  if emu_dump && emu_find node Stop >/dev/null; then emu_tap Stop; fi
}

emu_session_lines() {
  compose logs --no-color ingest 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep "session started" || true
}

emu_smoke() {
  { set +x; } 2>/dev/null # never trace the stream or output key
  local down=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --down) down=1; shift ;;
      *) usage_die "emu smoke: unknown argument $1" ;;
    esac
  done
  local t_start=$SECONDS
  rest_api_check
  if running; then log "$PROJECT is already up"; else cmd_up; fi
  ensure_user >/dev/null
  emu_up
  emu_install
  emu_login
  local out="$RIG_DIR/emu-smoke"
  rm -rf -- "$out"
  mkdir -p "$out"
  chmod 0700 "$out"

  emu_open_stream_test
  local creds
  creds="$(phone_creds)" || die "no stream key for $USER_NAME"
  emu_tap "Stream key"
  (
    eval "$creds"
    printf '%s\n' "$SWL_STREAM_KEY"
  ) | emu_type
  creds=""
  emu_hide_ime
  local ingest
  ingest="10.0.2.2:$(emu_phone_port)"
  emu_dump && emu_find node "$ingest" >/dev/null || die "the Stream test's ingest override is not $ingest"
  local sw
  for _ in 1 2 3 4; do
    emu_dump && sw="$(emu_find switch "Allow software encoder (debug build only)")" && break
    emu_scroll
  done
  [ -n "${sw:-}" ] || die "no software encoder switch on the Stream test screen"
  if [ "${sw##* }" != true ]; then
    # shellcheck disable=SC2086
    emu_adb shell input tap ${sw% *}
    sleep 1
  fi

  local before sid="" line="" i
  before="$(emu_session_lines | wc -l)"
  emu_tap Start
  log "stream started on $EMU_SERIAL; waiting for the ingest's 'session started'"
  for i in $(seq 1 60); do
    line="$(emu_session_lines | tail -n +"$((before + 1))" | tail -n 1)"
    [ -z "$line" ] || break
    sleep 1
  done
  [[ "$line" =~ session=([0-9a-f]+) ]] && sid="${BASH_REMATCH[1]}"

  local keyx pull_rc=1 latency_ms=2000 pull_name="$PROJECT-emu-smoke-pull"
  trap '"$DOCKER" rm -f "'"$pull_name"'" >/dev/null 2>&1 || true' EXIT
  if [ -n "$sid" ]; then
    [[ "$line" =~ latency_ms=([0-9]+) ]] && latency_ms="${BASH_REMATCH[1]}"
    sleep "$((latency_ms / 1000 + 2))"
    keyx="$(flock "$RIG_DIR/.user.lock" python3 -I "$RIG_USER" --name "$USER_NAME" --export-fd 3 3>&1 >/dev/null)" ||
      die "no output key for $USER_NAME"
    log "session $sid started (latency budget $latency_ms ms); SRT pull for 10 s (log: $out/pull.log)"
    set +e
    (
      eval "$keyx"
      exec "$DOCKER" compose -p "$PROJECT" -f "$COMPOSE_FILE" run --rm -T --no-deps --name "$pull_name" \
        -e SWL_OUTPUT_KEY srt-pull 10
    ) >"$out/pull.ts" 2>"$out/pull.log"
    pull_rc=$?
    set -e
    keyx=""
  fi
  emu_stop_stream
  compose logs --no-color ingest 2>&1 | sed 's/\x1b\[[0-9;]*m//g' >"$out/ingest.log" || true
  local caller=0
  if [ -n "$sid" ] && grep "SRT output: caller connected" "$out/ingest.log" | grep "session=$sid" >/dev/null; then caller=1; fi
  local bytes=0 packets=0 badsync=0 pat=0 vpes=0 apes=0
  [ -s "$out/pull.ts" ] && read -r bytes packets badsync pat vpes apes < <(ts_check "$out/pull.ts")

  local fails=()
  [ -n "$sid" ] || fails+=("the ingest logged no new 'session started' after Start")
  [ "$caller" = 1 ] || fails+=("the ingest did not log 'SRT output: caller connected' for the session")
  [ "$pull_rc" = 0 ] || fails+=("the SRT pull failed (exit $pull_rc)")
  [ "$bytes" -ge 100000 ] || fails+=("the SRT pull got $bytes bytes (want >= 100000)")
  [ "$badsync" = 0 ] && [ "$packets" -gt 0 ] || fails+=("the SRT pull is not clean MPEG-TS ($badsync bad of $packets packets)")
  [ "$pat" -gt 0 ] && [ "$vpes" -ge 150 ] || fails+=("the SRT pull lacks PAT/video (PAT $pat, video PES $vpes; want >= 150)")

  echo "[rig] emu smoke $PROJECT ($EMU_SERIAL): session ${sid:--}, SRT caller connected: $([ "$caller" = 1 ] && echo yes || echo no)"
  echo "[rig] emu smoke $PROJECT: SRT pull exit $pull_rc, $bytes bytes, $packets TS packets ($badsync bad sync)," \
    "PAT $pat, video PES $vpes, audio PES $apes; $(tail -n 1 "$out/pull.log" 2>/dev/null || true)"
  if [ "$down" = 1 ]; then cmd_down; fi
  if [ ${#fails[@]} = 0 ]; then
    echo "[rig] emu smoke $PROJECT: PASS in $((SECONDS - t_start)) s (logs: $out)"
    return 0
  fi
  local f
  for f in "${fails[@]}"; do echo "[rig] emu smoke $PROJECT: FAIL: $f"; done
  echo "[rig] emu smoke $PROJECT: FAIL (logs: $out)"
  return 1
}

cmd_emu() {
  [ $# -ge 1 ] || usage_die "emu needs a command (up | install | login | serial | down | smoke)"
  local sub="$1"
  shift
  case "$sub" in
    smoke) emu_smoke "$@"; return ;;
  esac
  [ $# = 0 ] || usage_die "emu $sub takes no arguments"
  case "$sub" in
    up) emu_up ;;
    install) emu_install ;;
    login) emu_login ;;
    serial) emu_read_record || die "$PROJECT has no emulator (rig.sh emu up)"; echo "$EMU_SERIAL" ;;
    down) emu_down ;;
    *) usage_die "unknown emu command: $sub (up | install | login | serial | down | smoke)" ;;
  esac
}
