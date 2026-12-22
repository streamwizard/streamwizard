#!/usr/bin/env python3
"""Record battery current once a second for a whole run, with Perfetto.

  scripts/android/power-trace.py <serial> <out-prefix> [seconds=360]
  scripts/android/power-trace.py --self-test

Why: `dumpsys battery` (heat-log.py) gets a new current value only about every
30 s on the S24; Perfetto's battery counters read the gauge every second. The
same trace polls CPU clock, CPU time and per-process CPU once a second, for
the Perfetto UI (ui.perfetto.dev).

Writes <out-prefix>.pftrace (raw trace) and <out-prefix>.battery.csv
(time_s, ma, volts, watts), prints the mean. Leaves nothing on the phone.
adb through emu.sh or $SWIRL_ADB, like heat-log.py. Needs `traceconv` on PATH
or in $SWIRL_TRACECONV for the CSV; without it the raw trace is kept.
No root needed. Run the phone unplugged.

Checked on the S24 Ultra (2026-12-14): battery counters and the polls work as
the shell user; power rails, thermal and GPU events give nothing there.
"""
import base64, csv, os, re, shutil, statistics, subprocess, sys, tempfile

EMU = os.path.join(os.path.dirname(os.path.abspath(__file__)), "emu.sh")
CONFIG = """buffers { size_kb: 65536 fill_policy: RING_BUFFER }
data_sources { config { name: "android.power" android_power_config {
  battery_poll_ms: 1000
  battery_counters: BATTERY_COUNTER_CAPACITY_PERCENT battery_counters: BATTERY_COUNTER_CHARGE
  battery_counters: BATTERY_COUNTER_CURRENT battery_counters: BATTERY_COUNTER_VOLTAGE } } }
data_sources { config { name: "linux.sys_stats" sys_stats_config {
  cpufreq_period_ms: 1000 stat_period_ms: 1000 stat_counters: STAT_CPU_TIMES } } }
data_sources { config { name: "linux.process_stats" process_stats_config { proc_stats_poll_ms: 5000 } } }
duration_ms: %d
"""


def adb(serial, *args, **kw):
    a = os.environ.get("SWIRL_ADB")
    cmd = [a, "-s", serial, *args] if a else [EMU, "adb", *args]
    return subprocess.run(cmd, env={**os.environ, "SWIRL_DEVICE": serial},
                          capture_output=True, text=True, **kw)


def battery_rows(text):
    """(time_s, ma, volts, watts) per battery packet of a `traceconv text` dump."""
    rows = []
    for ts, body in re.findall(r"timestamp: (\d+)\n\s*battery \{\n(.*?)\n\s*\}", text, re.S):
        cur, volt = re.search(r"current_ua: (-?\d+)", body), re.search(r"voltage_uv: (\d+)", body)
        if not (cur and volt):
            continue
        raw = abs(int(cur.group(1)))
        # shortcut: unit guessed from size, as in heat-log.py (Samsung reports mA in this
        # field, most others µA). Check the first trace on a new phone model.
        ma = raw / 1000 if raw > 20000 else raw
        volts = int(volt.group(1)) / 1e6
        rows.append((int(ts) / 1e9, ma, volts, ma / 1000 * volts))
    return [(round(t - rows[0][0], 1), ma, v, round(w, 3)) for t, ma, v, w in rows]


CFG = f"/data/misc/perfetto-configs/swirl-power-{os.getpid()}.cfg"


def record(serial, seconds, trace_path):
    dev = f"/data/misc/perfetto-traces/swirl-power-{os.getpid()}.pftrace"
    try:
        # The config goes in a file: the Windows adb behind emu.sh drops stdin ("TraceConfig is empty").
        cfg = base64.b64encode((CONFIG % (seconds * 1000)).encode()).decode()
        r = adb(serial, "shell", f"echo {cfg} | base64 -d > {CFG} && perfetto -c {CFG} --txt -o {dev}",
                timeout=seconds + 60)
        if r.returncode:
            sys.exit(f"perfetto failed: {r.stderr.strip() or r.stdout.strip()}")
        # base64, not adb pull: emu.sh runs the Windows adb and strips CR from stdout.
        r = adb(serial, "shell", f"base64 {dev}", timeout=300)
        data = base64.b64decode(r.stdout) if r.returncode == 0 else b""
        if not data:
            sys.exit(f"pulling the trace failed: {r.stderr.strip() or 'empty answer'}")
        with open(trace_path, "wb") as f:
            f.write(data)
    except subprocess.TimeoutExpired:
        sys.exit("adb timed out while recording or pulling the trace")
    finally:
        adb(serial, "shell", f"rm -f {dev} {CFG}", timeout=20)


def self_test():
    text = """packet {
  timestamp: 1000000000
  battery {
    charge_counter_uah: 3613884
    current_ua: -1000
    voltage_uv: 4000000
  }
}
packet {
  timestamp: 2500000000
  battery {
    current_ua: -1500000
    voltage_uv: 3800000
  }
}
packet {
  timestamp: 3000000000
  battery {
    capacity_percent: 73.0
  }
}
"""
    assert battery_rows(text) == [(0.0, 1000, 4.0, 4.0), (1.5, 1500.0, 3.8, 5.7)], battery_rows(text)
    assert battery_rows("") == []
    print("self-test ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    serial, prefix = sys.argv[1], sys.argv[2]
    seconds = int(sys.argv[3]) if len(sys.argv) > 3 else 360
    trace = prefix + ".pftrace"
    record(serial, seconds, trace)
    tool = os.environ.get("SWIRL_TRACECONV") or shutil.which("traceconv")
    if not tool:
        sys.exit(f"traceconv not found (PATH or $SWIRL_TRACECONV): no CSV. Raw trace kept: {trace}")
    with tempfile.TemporaryDirectory() as d:
        txt = os.path.join(d, "trace.txt")
        subprocess.run([tool, "text", trace, txt], check=True, capture_output=True)
        with open(txt, errors="replace") as f:
            rows = battery_rows(f.read())
    if not rows:
        sys.exit(f"no battery samples in {trace}: this phone gives Perfetto no battery counters")
    with open(prefix + ".battery.csv", "w", newline="") as f:
        csv.writer(f).writerows([("time_s", "ma", "volts", "watts"), *rows])
    watts = [r[3] for r in rows]
    print(f"{serial} -> {prefix}.battery.csv\n1 s power: {statistics.mean(watts):.2f} W mean, "
          f"{statistics.pstdev(watts):.2f} W spread, {len(rows)} samples over {rows[-1][0]:.0f} s")


if __name__ == "__main__":
    main()
