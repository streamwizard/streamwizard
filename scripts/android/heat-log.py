#!/usr/bin/env python3
"""Log a phone's battery power, temperatures and throttling to CSV during one test run.

  scripts/android/heat-log.py [--run-stats] <serial> <out.csv> [seconds=600] [interval=5]
  scripts/android/heat-log.py --self-test

Per sample: battery current and voltage, the thermal service sensors, every
kernel thermal zone (z_*), Samsung's board thermistors (sec_*), the throttling
switches that are not 0, thermal headroom, CPU clock and clock cap per cluster,
GPU load. Once a minute: cellular and Wi-Fi signal. What it means and how to
run: research note heat-2026-12-11/test-method.

Reads only (dumpsys and sysfs over adb, through emu.sh), except --run-stats:
that resets the phone's battery statistics at the start, and at the end writes
<out.csv>.run.txt with modem and Wi-Fi radio times, camera sensor mode and
display mode for exactly this run.

Run the phone unplugged on wireless adb: on a charger the battery current is
not the phone's power. Prints average watts and the temperature rise per
minute at the end.
"""
import csv, os, re, statistics, subprocess, sys, time

EMU = os.path.join(os.path.dirname(os.path.abspath(__file__)), "emu.sh")
# `read` instead of `cat` in the loops: about 250 files per sample, and a process per
# file would itself load the phone we are measuring.
SHELL = r"""dumpsys battery; echo @@SYS
cat /sys/class/power_supply/battery/current_now 2>/dev/null
echo @@TH; dumpsys thermalservice
echo @@Z; for z in /sys/class/thermal/thermal_zone*; do t=; v=; read t < $z/type; read v < $z/temp; echo "$t $v"; done 2>/dev/null
echo @@SEC; for d in /sys/class/sec/sec-*-thermistor; do v=; read v < $d/temperature; echo "${d##*/} $v"; done 2>/dev/null
echo @@CD; for c in /sys/class/thermal/cooling_device*; do t=; v=; read v < $c/cur_state; [ "$v" = 0 ] && continue; read t < $c/type; echo "$t $v"; done 2>/dev/null
echo @@HR; cmd thermalservice headroom 10 2>/dev/null
echo @@CPU; for c in /sys/devices/system/cpu/cpufreq/policy*; do f=; m=; read f < $c/scaling_cur_freq; read m < $c/scaling_max_freq; echo "${c##*policy} $f $m"; done 2>/dev/null
echo @@GPU; cat /sys/class/kgsl/kgsl-3d0/gpu_busy_percentage 2>/dev/null
"""
# Once a minute: these dumps are too heavy for every sample.
SIGNAL = r"""echo @@SIG; dumpsys telephony.registry | grep -m4 -E "mSignalStrength=|mBand=[1-9]"
echo @@WIFI; cmd wifi status | grep -m1 "RSSI:"
"""
SIGNAL_EVERY = 12
RUN_STATS = r"""echo "== modem and Wi-Fi radio times since the reset"
dumpsys batterystats | sed -n "/Cellular Statistics:/,/GPS Statistics:/p"
echo "== camera sensor mode (empty: camera closed)"
dumpsys media.camera | grep -m4 -A1 -E "rawBinningFactorUsed \(|unihal.binningSize|sensor.pixelMode \("
echo "== display"
dumpsys display | grep -m2 -E "mActiveSfDisplayMode|mActiveRenderFrameRate"
"""


def parse(text):
    """One sample: dict with ma, volts, batt_c, plugged, status and one key per HAL sensor."""
    parts = re.split(r"^@@(\w+)[ \t]*\n?", text, flags=re.M)
    batt, sec = parts[0], dict(zip(parts[1::2], parts[2::2]))
    sysfs, thermal = sec.get("SYS", ""), sec.get("TH", "")

    def field(name):
        m = re.search(rf"^\s*{name}:\s*(-?\d+)", batt, re.M)
        return int(m.group(1)) if m else None

    raw = field("current now")
    if raw is None and sysfs.strip().lstrip("-").isdigit():
        raw = int(sysfs.strip())
    # shortcut: unit guessed from size (Samsung reports mA, most others µA);
    # a phone never draws 20 A. Check the first sample on a new phone model.
    ma = None if raw is None else abs(raw) / 1000 if abs(raw) > 20000 else abs(raw)
    row = {
        "ma": ma,
        "volts": None if field("voltage") is None else field("voltage") / 1000,
        "batt_c": None if field("temperature") is None else field("temperature") / 10,
        "plugged": int(bool(re.search(r"^\s*(AC|USB|Wireless|Dock) powered: true", batt, re.M))),
        "status": None,
    }
    m = re.search(r"Thermal Status:\s*(\d+)", thermal)
    if m:
        row["status"] = int(m.group(1))
    # Only the live HAL list: the cached list above it can be stale.
    hal = thermal.partition("Current temperatures from HAL")[2].partition("Current cooling")[0]
    for value, name in re.findall(r"mValue=(-?[\d.]+),.*?mName=([^,}]+)", hal):
        row[name.strip()] = float(value)
    for name, raw in re.findall(r"^(\S+) (-?\d+)$", sec.get("Z", ""), re.M):
        if int(raw) > -100000:  # -273000: sensor switched off (mmWave, power monitors)
            row["z_" + name] = int(raw) / 1000
    for name, raw in re.findall(r"^sec-(\w+)-thermistor (-?\d+)$", sec.get("SEC", ""), re.M):
        row["sec_" + name] = int(raw) / 10
    if "CD" in sec:  # any switch above 0: the phone is holding that part back
        row["throttle"] = ";".join(f"{n}={v}" for n, v in re.findall(r"^(\S+) (\d+)$", sec["CD"], re.M))
    m = re.search(r"seconds: (-?[\d.]+)", sec.get("HR", ""))
    if m:
        row["headroom"] = float(m.group(1))
    for policy, cur, cap in re.findall(r"^(\d+) (\d+) (\d+)$", sec.get("CPU", ""), re.M):
        row[f"cpu{policy}_khz"], row[f"cpu{policy}_cap_khz"] = int(cur), int(cap)
    m = re.match(r"\s*(\d+)", sec.get("GPU", ""))
    if m:
        row["gpu_busy"] = int(m.group(1))
    if "SIG" in sec:
        m = re.search(r"rsrp=(-?\d+) rsrq=(-?\d+) rssnr=(-?\d+)", sec["SIG"])
        if m and abs(int(m.group(1))) < 1000:  # 2147483647: no LTE cell
            row["rsrp"], row["rsrq"], row["sinr"] = map(int, m.groups())
        m = re.search(r"mNetworkType=(\w+).*?mBand=([1-9]\d*)", sec["SIG"])
        row["cell"] = f"{m.group(1)} band {m.group(2)}" if m else ""
        m = re.search(r"RSSI: (-?\d+)", sec.get("WIFI", ""))
        row["wifi_rssi"] = int(m.group(1)) if m else None
    return row


# Present in the first sample (it asks for the signal), empty in between.
SIGNAL_COLUMNS = ["rsrp", "rsrq", "sinr", "cell", "wifi_rssi"]


def adb_shell(serial, script, timeout=20):
    # SWIRL_ADB: an adb that reaches the phone itself (Linux adb over Wi-Fi), for when the
    # WSL-to-Windows link that emu.sh needs is down.
    adb = os.environ.get("SWIRL_ADB")
    cmd = [adb, "-s", serial, "shell", script] if adb else [EMU, "adb", "shell", script]
    return subprocess.run(cmd, env={**os.environ, "SWIRL_DEVICE": serial},
                          capture_output=True, text=True, timeout=timeout).stdout


def sample(serial, signal=False):
    return parse(adb_shell(serial, SHELL + (SIGNAL if signal else "")))


def summary(rows, gaps=0):
    watts = [r["ma"] / 1000 * r["volts"] for r in rows if r["ma"] is not None]
    lines = [f"samples: {len(rows)} of {len(rows) + gaps}"]
    if watts:
        lines.append(f"average power: {statistics.mean(watts):.2f} W")
    for key in ("SKIN", "batt_c"):
        temps = [r[key] for r in rows if r.get(key) is not None]
        if len(temps) > 1:
            minutes = [r["time"] / 60 for r in rows if r.get(key) is not None]
            slope = statistics.linear_regression(minutes, temps).slope
            lines.append(f"{key}: {temps[0]:.1f} -> {temps[-1]:.1f} °C, {slope:+.2f} °C/min")
    status = [r["status"] for r in rows if r["status"] is not None]
    if status:
        lines.append(f"highest thermal status: {max(status)}")
    throttled = sorted({t.split("=")[0] for r in rows for t in (r.get("throttle") or "").split(";") if t})
    if throttled:
        lines.append("throttled by the phone: " + ", ".join(throttled))
    if any(r["plugged"] for r in rows):
        lines.append("WARNING: phone was on a charger, the power figure is not valid")
    return "\n".join(lines)


def self_test():
    text = """  AC powered: false
  USB powered: false
  voltage: 3820
  temperature: 345
  current now: -1230
@@SYS
-1230
@@TH
Thermal Status: 1
Cached temperatures:
	Temperature{mValue=99.0, mType=3, mName=SKIN, mStatus=0}
Current temperatures from HAL:
	Temperature{mValue=41.5, mType=3, mName=SKIN, mStatus=1}
	Temperature{mValue=60.5, mType=4, mName=PA, mStatus=0}
Current cooling devices from HAL:
@@Z
camera-0 43200
mdmss-1 51000
mmw0 -273000
@@SEC
sec-wf-thermistor 231
@@CD
modem_lte_dsc 2
cpufreq-cpu7 5
@@HR
Headroom in 10 seconds: 0.5
@@CPU
0 1689600 2265600
7 672000 2745600
@@GPU
37 %
@@SIG
    mSignalStrength=SignalStrength:{mCdma=x,mLte=CellSignalStrengthLte: rssi=-83 rsrp=-111 rsrq=-14 rssnr=3 cqi=1}
    mPhysicalChannelConfigs=[{mNetworkType=LTE,mFrequencyRange=LOW,mPhysicalCellId=135,mBand=8,mDownlinkFrequency=-1}]
@@WIFI
WifiInfo: SSID: "x", RSSI: -52, Link speed: 866Mbps
"""
    row = parse(text)
    assert row["ma"] == 1230 and row["volts"] == 3.82 and row["batt_c"] == 34.5, row
    assert row["plugged"] == 0 and row["status"] == 1, row
    assert row["SKIN"] == 41.5 and row["PA"] == 60.5, row
    assert row["z_camera-0"] == 43.2 and row["z_mdmss-1"] == 51.0 and "z_mmw0" not in row, row
    assert row["sec_wf"] == 23.1 and row["headroom"] == 0.5 and row["gpu_busy"] == 37, row
    assert row["throttle"] == "modem_lte_dsc=2;cpufreq-cpu7=5", row
    assert row["cpu7_khz"] == 672000 and row["cpu0_cap_khz"] == 2265600, row
    assert (row["rsrp"], row["sinr"], row["cell"], row["wifi_rssi"]) == (-111, 3, "LTE band 8", -52), row
    quiet = parse(text.partition("@@SIG")[0].replace("modem_lte_dsc 2\ncpufreq-cpu7 5\n", ""))
    assert quiet["throttle"] == "" and "rsrp" not in quiet, quiet
    old = parse(text.partition("@@Z")[0])  # the format before the extra sections, e.g. an old phone-side log
    assert old["SKIN"] == 41.5 and "throttle" not in old, old
    micro = parse(text.replace("current now: -1230", "").replace("-1230", "-1230000"))
    assert micro["ma"] == 1230, micro
    assert parse(text.replace("USB powered: false", "USB powered: true"))["plugged"] == 1
    assert parse("")["volts"] is None
    rows = [dict(row, SKIN=40.0 + i, time=60 * i) for i in range(3)]
    assert "4.70 W" in summary(rows) and "+1.00 °C/min" in summary(rows), summary(rows)
    assert "throttled by the phone: cpufreq-cpu7, modem_lte_dsc" in summary(rows), summary(rows)
    print("self-test ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    args = [a for a in sys.argv[1:] if a != "--run-stats"]
    run_stats = "--run-stats" in sys.argv
    if len(args) < 2:
        sys.exit(__doc__)
    serial, path = args[0], args[1]
    seconds = int(args[2]) if len(args) > 2 else 600
    interval = int(args[3]) if len(args) > 3 else 5
    for _ in range(5):  # the WSL-to-Windows link drops calls now and then
        first = sample(serial, signal=True)
        if first["ma"] is not None:
            break
        time.sleep(2)
    if first["ma"] is None:
        sys.exit(f"{serial}: no battery current in dumpsys or sysfs, cannot measure power")
    if run_stats:
        adb_shell(serial, "dumpsys batterystats --reset")
    # Sensor set is fixed by the first sample; the signal columns too, also with no SIM.
    columns = ["time"] + list(first) + [c for c in SIGNAL_COLUMNS if c not in first]
    rows, start = [], time.time()
    with open(path, "w", newline="") as f:
        out = csv.DictWriter(f, columns, extrasaction="ignore")
        out.writeheader()
        for tick in range(seconds // interval + 1):
            time.sleep(max(0, start + tick * interval - time.time()))
            try:
                row = sample(serial, signal=tick % SIGNAL_EVERY == 0) if tick else first
            except subprocess.TimeoutExpired:
                continue  # wireless adb drops now and then; a gap beats a dead run
            if row["volts"] is None:
                continue  # empty answer from adb
            row = {"time": round(time.time() - start), **row}
            rows.append(row)
            out.writerow(row)
            f.flush()
    print(f"{serial} -> {path}\n{summary(rows, seconds // interval + 1 - len(rows))}")
    if run_stats:
        stats = adb_shell(serial, RUN_STATS, timeout=60)
        with open(path + ".run.txt", "w") as f:
            f.write(stats)
        print("".join(line + "\n" for line in stats.splitlines()
                      if re.search(r"Cellular (Sleep|Rx) time|dBm:|WiFi (Sleep|Idle|Rx|Tx) time", line)), end="")


if __name__ == "__main__":
    main()
