#!/usr/bin/env python3
"""A power run with Wi-Fi off: the phone logs itself, because adb runs over Wi-Fi.

  scripts/android/power-run-offline.py start <serial> <irlpro|ours> [seconds=1200]
  scripts/android/power-run-offline.py collect <serial> <out-dir>
  scripts/android/power-run-offline.py --self-test

`start` pushes a script to the phone and starts it detached. The script turns
Wi-Fi off and mobile data on, opens the app and goes live by taps, logs the
heat-log.py sample every 5 s, records the power-trace.py trace and a 30 s
sched-summary.py trace at 120 s, then stops the app, puts mobile data back as
it was and turns Wi-Fi back on (also when it fails). The phone must be unlocked, screen on.
`collect` (after Wi-Fi is back and /sdcard/swirl-run/done exists) pulls the
files and writes the same set as power-run.sh: heat.csv, heat.csv.run.txt,
heat-summary.txt (with the 1 s power line), power.battery.csv, sched.txt,
pipepower.txt.
Needs $SWIRL_ADB (a Linux adb that reaches the phone) and traceconv.

IRL Pro goes live only when its start dialog names a connection whose name
starts with "local-": never a production one.
shortcut: tap positions are for the S24 Ultra in landscape (2340x1080); other
phones need their own.
"""
import csv, importlib.util, os, re, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
DIR = "/sdcard/swirl-run"
TRACES = "/data/misc/perfetto-traces"
GO_LIVE = {
    "irlpro": """APP=app.irlpro.android; am force-stop $APP; sleep 1
monkey -p app.irlpro.android -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 6
input tap 1215 972; sleep 2
uiautomator dump $D/dlg.xml >/dev/null 2>&1
grep -q "start broadcast to connection:&#10;local-" $D/dlg.xml || { rm -f $D/dlg.xml; echo "start dialog is not for a local connection" > $D/error; exit 1; }
rm -f $D/dlg.xml
input tap 1656 691""",
    "ours": """APP=com.streamwizard.irl
input tap 1266 903; sleep 3
# Right after the switch to cellular the first GO LIVE tap may not take: tap until the screen says LIVE.
n=0; while :; do
  input tap 2205 945; sleep 6
  uiautomator dump $D/dlg.xml >/dev/null 2>&1
  grep -q 'text="LIVE"' $D/dlg.xml && break
  n=$((n + 1)); [ $n -ge 6 ] && { echo "our app did not go live" > $D/error; exit 1; }
  grep -q 'text="OFFLINE"' $D/dlg.xml || sleep 6
done
rm -f $D/dlg.xml""",
}


# Before Wi-Fi goes off. Our debug build reaches the local Supabase only through
# adb reverse (set tcp:54321 and tcp:8080 first), so it must open and renew its
# login while adb is still there.
PRE = {"ours": "monkey -p com.streamwizard.irl -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 10"}


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def phone_script(app, seconds):
    heat, power, sched = load("heat-log"), load("power-trace"), load("sched-summary")
    ticks = seconds // 5 + 1
    return f"""D={DIR}; rm -rf $D; mkdir -p $D
rm -f {TRACES}/swirl-off-*.pftrace
APP=; MD=$(settings get global mobile_data)
finish() {{ trap - EXIT; [ -n "$APP" ] && am force-stop $APP; [ "$MD" = 1 ] || svc data disable; svc wifi enable; input keyevent 3; date +%s > $D/done; }}
trap finish EXIT; trap 'exit 1' INT TERM HUP
dumpsys battery > $D/battery.txt
{PRE.get(app, "")}
svc wifi disable; svc data enable; sleep 15
dumpsys batterystats --reset >/dev/null
logcat -c
{GO_LIVE[app]}
date +%s > $D/golive
# cat: perfetto may not read the shell's here-document file itself (SELinux).
cat <<'CFG' | perfetto --background -c - --txt -o {TRACES}/swirl-off-power.pftrace >/dev/null 2>&1
{power.CONFIG % (seconds * 1000)}CFG
(sleep 120; ps -A -o PID,NAME > $D/ps.txt; cat <<'CFG' | perfetto -c - --txt -o {TRACES}/swirl-off-sched.pftrace >/dev/null 2>&1
{sched.CONFIG % 30000}CFG
) &
start=$(date +%s); i=0
while [ $i -lt {ticks} ]; do
  now=$(date +%s); w=$((start + i * 5 - now)); [ $w -gt 0 ] && sleep $w
  echo "@@@SAMPLE $(($(date +%s) - start))"
  {heat.SHELL}
  [ $((i % {heat.SIGNAL_EVERY})) -eq 0 ] && {{ {heat.SIGNAL}
  }}
  i=$((i + 1))
done > $D/raw.txt 2>/dev/null
{{ {heat.RUN_STATS}
}} > $D/run.txt 2>&1
uiautomator dump $D/ui-end.xml >/dev/null 2>&1
logcat -d -s PipePower:I CamPower:I > $D/pipepower.txt 2>/dev/null
sleep 3
"""


def adb(serial, *args, text=True, **kw):
    return subprocess.run([os.environ["SWIRL_ADB"], "-s", serial, *args], capture_output=True, text=text, **kw)


def rows_of(raw, heat):
    """raw.txt -> heat-log rows; the column set comes from the first sample, as in heat-log.py."""
    rows = []
    for secs, body in re.findall(r"^@@@SAMPLE (\d+)\n(.*?)(?=^@@@SAMPLE |\Z)", raw, re.S | re.M):
        row = heat.parse(body)
        if row["volts"] is not None:
            rows.append({"time": int(secs), **row})
    return rows


def start(serial, app, seconds):
    with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as f:
        f.write(phone_script(app, seconds))
    try:
        r = adb(serial, "push", f.name, "/data/local/tmp/swirl-offline.sh")
        if r.returncode:
            sys.exit(f"push failed: {r.stderr.strip()}")
    finally:
        os.unlink(f.name)
    adb(serial, "shell", "setsid nohup sh /data/local/tmp/swirl-offline.sh >/dev/null 2>&1 &", timeout=20)
    print(f"started on {serial}: {app}, {seconds} s, Wi-Fi goes off now")


def collect(serial, out):
    heat, power, sched = load("heat-log"), load("power-trace"), load("sched-summary")
    if adb(serial, "shell", f"cat {DIR}/done", timeout=20).returncode:
        sys.exit("the run is not finished (no done file)")
    err = adb(serial, "shell", f"cat {DIR}/error 2>/dev/null", timeout=20).stdout.strip()
    if err:
        sys.exit(f"the run failed on the phone: {err}")
    os.makedirs(out, exist_ok=True)
    get = lambda name: adb(serial, "exec-out", f"cat {name}", text=False, timeout=300).stdout
    for name in ("battery.txt", "pipepower.txt", "golive", "done", "ps.txt"):
        with open(os.path.join(out, name), "wb") as f:
            f.write(get(f"{DIR}/{name}"))
    rows = rows_of(get(f"{DIR}/raw.txt").decode(errors="replace"), heat)
    if not rows:
        sys.exit("no samples in raw.txt")
    columns = ["time"] + [c for c in rows[0] if c != "time"] + [c for c in heat.SIGNAL_COLUMNS if c not in rows[0]]
    with open(os.path.join(out, "heat.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, columns, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    with open(os.path.join(out, "heat.csv.run.txt"), "wb") as f:
        f.write(get(f"{DIR}/run.txt"))
    # Only the visible texts of the end screen: proof of "live", no layout dump kept.
    texts = re.findall(r'(?:text|content-desc)="([^"]+)"', get(f"{DIR}/ui-end.xml").decode(errors="replace"))
    lines = [heat.summary(rows), "end screen: " + " | ".join(t for t in texts if len(t) < 40)]
    for kind in ("power", "sched"):
        with open(os.path.join(out, f"{kind}.pftrace" if kind == "power" else "sched.txt.pftrace"), "wb") as f:
            f.write(get(f"{TRACES}/swirl-off-{kind}.pftrace"))
    tool = os.environ.get("SWIRL_TRACECONV") or "traceconv"
    with tempfile.TemporaryDirectory() as d:
        subprocess.run([tool, "text", os.path.join(out, "power.pftrace"), d + "/t"], check=True, capture_output=True)
        with open(d + "/t", errors="replace") as f:
            watts = power.battery_rows(f.read())
    with open(os.path.join(out, "power.battery.csv"), "w", newline="") as f:
        csv.writer(f).writerows([("time_s", "ma", "volts", "watts"), *watts])
    mean = sum(r[3] for r in watts) / len(watts) if watts else float("nan")
    lines.append(f"1 s power: {mean:.2f} W mean, {len(watts)} samples")
    with open(os.path.join(out, "ps.txt")) as f:
        names = {int(a): b for a, b in (l.split(None, 1) for l in f.read().splitlines()[1:] if len(l.split(None, 1)) == 2) if a.isdigit()}
    table = sched.summarise(sched.to_text(os.path.join(out, "sched.txt.pftrace")), names)
    with open(os.path.join(out, "sched.txt"), "w") as f:
        f.write(table + "\n")
    with open(os.path.join(out, "heat-summary.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    adb(serial, "shell", f"rm -rf {DIR} {TRACES}/swirl-off-*.pftrace /data/local/tmp/swirl-offline.sh", timeout=20)
    print("\n".join(lines + table.splitlines()[:8]))


def self_test():
    heat = load("heat-log")
    script = phone_script("irlpro", 60)
    assert "local-" in script and "svc wifi enable" in script and "duration_ms: 60000" in script
    assert subprocess.run(["sh", "-n"], input=script, text=True).returncode == 0
    raw = "@@@SAMPLE 0\n  voltage: 3820\n  temperature: 345\n  current now: -1230\n@@SYS\n-1230\n@@@SAMPLE 5\n  voltage: 3800\n  temperature: 350\n"
    rows = rows_of(raw, heat)
    assert [r["time"] for r in rows] == [0, 5] and rows[0]["ma"] == 1230 and rows[1]["batt_c"] == 35.0, rows
    print("self-test ok")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a == ["--self-test"]:
        self_test()
    elif len(a) >= 3 and a[0] == "start" and a[2] in GO_LIVE:
        start(a[1], a[2], int(a[3]) if len(a) > 3 else 1200)
    elif len(a) == 3 and a[0] == "collect":
        collect(a[1], a[2])
    else:
        sys.exit(__doc__)
