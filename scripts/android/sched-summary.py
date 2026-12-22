#!/usr/bin/env python3
"""Record a 30 s Perfetto scheduler trace and print CPU use per process group.

  scripts/android/sched-summary.py <serial> <out.txt> [seconds=30]
  scripts/android/sched-summary.py --self-test

Per group: "cores" = CPU-seconds per second, "GHz-cores" = CPU-seconds per
second x core frequency (so runs at different throttle states compare).
Reads: adb shell perfetto (sched_switch, cpu_frequency, task_rename,
process_stats), through emu.sh (or $SWIRL_ADB, like heat-log.py). Needs
`traceconv` (Perfetto) on PATH or in $SWIRL_TRACECONV; it turns the trace
into ftrace text (`traceconv systrace`). Without it the script stops with an
error and keeps the raw trace at <out.txt>.pftrace to convert elsewhere.
Writes <out.txt> (the table) and <out.txt>.pftrace. Leaves nothing on the
phone: the trace in /data/misc/perfetto-traces is deleted after the pull.
No root needed (perfetto runs as shell). Run the phone unplugged.
"""
import base64, os, re, shutil, subprocess, sys, tempfile
from collections import defaultdict

EMU = os.path.join(os.path.dirname(os.path.abspath(__file__)), "emu.sh")
APP = "com.streamwizard.irl"  # broken down per thread name
# Group table, first match wins. Names match a process name (comm is cut to 15
# chars, so a cut name matches too); entries starting with "re:" are regexes.
GROUPS = [
    ("camera provider", ["vendor.samsung.hardware.camera.provider", "cameraserver"]),
    ("codec", ["media.codec", "media.swcodec", "media.c2", "mediaserver", "media.hwcodec"]),
    ("surfaceflinger", ["surfaceflinger"]),
    ("system_server", ["system_server"]),
    ("wifi and network", ["wificond", "netd", "wpa_supplicant", "re:wlan|dhd|cnss|irq/.*wl"]),
    ("audio", ["audioserver", "audio.service"]),
]
CONFIG = """buffers { size_kb: 65536 fill_policy: DISCARD }
data_sources { config { name: "linux.ftrace" ftrace_config {
  ftrace_events: "sched/sched_switch"
  ftrace_events: "power/cpu_frequency"
  ftrace_events: "task/task_rename" } } }
data_sources { config { name: "linux.process_stats" } }
# sys_stats gives cpufreq even for a CPU whose frequency never changes; not parsed yet.
data_sources { config { name: "linux.sys_stats" sys_stats_config { cpufreq_period_ms: 100 } } }
duration_ms: %d
"""

LINE = re.compile(r"^\s*(.+)-(\d+)\s+\(\s*(\d+|-+)\)\s+\[(\d+)\]\s+\S+\s+([\d.]+):\s+(\w+):\s*(.*)$")
SWITCH = re.compile(r"prev_comm=(.*?) prev_pid=(\d+) .*? ==> next_comm=(.*?) next_pid=(\d+)")


def parse(text):
    """ftrace text -> (span s, {(tid, comm): [cpu_s, ghz_s]}, {tid: comm}, {tid: tgid}, CPU-s without frequency)."""
    cpu = {}  # cpu -> [task (tid, comm), since, kHz]
    usage = defaultdict(lambda: [0.0, 0.0])
    nofreq = [0.0]  # CPU-seconds that ran while the CPU had no cpu_frequency event yet
    comms, tgids, t0, t1 = {}, {}, None, 0.0

    def flush(c, t):
        st = cpu.get(c)
        if st and st[0] and st[0][0] != 0 and t > st[1]:
            usage[st[0]][0] += t - st[1]
            usage[st[0]][1] += (t - st[1]) * st[2] / 1e6
            if not st[2]:
                nofreq[0] += t - st[1]
        if st:
            st[1] = t

    for raw in text.splitlines():
        m = LINE.match(raw)
        if not m:
            continue
        name, tid, tgid, c, t, event, rest = m.groups()
        c, t, tid = int(c), float(t), int(tid)
        t0 = t if t0 is None else t0
        t1 = t
        if tgid.isdigit():
            tgids[tid] = int(tgid)
        if event == "sched_switch" and (s := SWITCH.search(rest)):
            prev, pid, nxt, nid = s.group(1), int(s.group(2)), s.group(3), int(s.group(4))
            comms[pid], comms[nid] = prev, nxt
            flush(c, t)
            cpu.setdefault(c, [None, t, 0])[0] = (nid, nxt)
        elif event == "cpu_frequency" and (f := re.search(r"state=(\d+) cpu_id=(\d+)", rest)):
            fc = int(f.group(2))
            flush(fc, t)
            cpu.setdefault(fc, [None, t, 0])[2] = int(f.group(1))
    # shortcut: tasks still running at the end are not counted for their last slice.
    return (t1 - t0 if t0 is not None else 0.0), usage, comms, tgids, nofreq[0]


def _match(entry, proc):
    if entry.startswith("re:"):
        return re.search(entry[3:], proc) is not None
    if proc == entry or (len(entry) > 4 and entry in proc):  # full names from ps carry a path or suffix
        return True
    # comm is cut to 15 chars. A cut name ending in "." is no evidence (see CUT_VENDOR).
    return len(proc) == 15 and not proc.endswith(".") and (entry.startswith(proc) or entry.endswith(proc))


CUT_VENDOR = "vendor.samsung.* (name cut)"  # every vendor.samsung.hardware.* service cuts to "vendor.samsung."
KERNEL_THREAD = re.compile(r"^(kworker/|ksoftirqd/|irq/|rcu|migration/)")


def group_of(proc, thread, kernel, unknown=False):
    if _match(APP, proc):
        return f"{APP}: {thread}"
    if len(proc) == 15 and proc == "vendor.samsung.":
        return CUT_VENDOR
    for name, entries in GROUPS:
        if any(_match(e, proc) or _match(e, thread) for e in entries if e.startswith("re:") or not kernel):
            return name
    return "kernel other" if kernel else "unknown tgid" if unknown else "everything else"


def summarise(text, names=None):
    """names: {pid: full process name} from `ps` on the phone; without it the 15-char comm is used."""
    names = names or {}
    span, usage, comms, tgids, nofreq = parse(text)
    if span <= 0:
        return "no scheduler events in the trace"
    rows = defaultdict(lambda: [0.0, 0.0])
    procs = defaultdict(lambda: [0.0, 0.0])  # processes outside the app, by full name
    codec = defaultdict(lambda: [0.0, 0.0])  # codec threads (SWIRL-479: which encoder stages run)
    for (tid, thread), (cpu_s, ghz_s) in usage.items():
        tgid = tgids.get(tid)
        proc = names.get(tgid) or (comms.get(tgid, thread) if tgid else thread)
        kernel = tgid == 2 or bool(KERNEL_THREAD.match(thread))
        g = group_of(proc, thread, kernel, unknown=tgid is None)
        rows[g][0] += cpu_s
        rows[g][1] += ghz_s
        if g == "codec":
            k = f"{proc.rsplit('/', 1)[-1][:24]}: {re.sub(r'(?<=[_:])[0-9]+', 'N', thread)}"
            codec[k][0] += cpu_s
            codec[k][1] += ghz_s
        if not g.startswith(APP):
            key = re.sub(r"[\d:]+", "N", thread) if kernel or tgid is None else proc
            procs[key[-60:]][0] += cpu_s
            procs[key[-60:]][1] += ghz_s
    out = [f"trace span {span:.1f} s", f"{'group':<44}{'cores':>8}{'GHz-cores':>11}"]
    for g, (cpu_s, ghz_s) in sorted(rows.items(), key=lambda r: -r[1][1]):
        out.append(f"{g:<44}{cpu_s / span:8.3f}{ghz_s / span:11.3f}")
    out.append(f"{'total':<44}{sum(r[0] for r in rows.values()) / span:8.3f}"
               f"{sum(r[1] for r in rows.values()) / span:11.3f}")
    total = sum(r[0] for r in rows.values())
    out.append(f"no known frequency: {nofreq:.2f} CPU-s of {total:.2f} ({100 * nofreq / total if total else 0:.1f}%)")
    out.append(f"\n{'top processes outside the app':<62}{'cores':>8}{'GHz-cores':>11}")
    for name, (cpu_s, ghz_s) in sorted(procs.items(), key=lambda r: -r[1][1])[:25]:
        out.append(f"{name:<62}{cpu_s / span:8.3f}{ghz_s / span:11.3f}")
    if codec:
        out.append(f"\n{'codec threads (instance numbers as N)':<62}{'cores':>8}{'GHz-cores':>11}")
        for name, (cpu_s, ghz_s) in sorted(codec.items(), key=lambda r: -r[1][1])[:15]:
            out.append(f"{name:<62}{cpu_s / span:8.3f}{ghz_s / span:11.3f}")
    return "\n".join(out)


def process_names(serial):
    """{pid: full process name}: the trace only has the 15-char comm."""
    r = adb(serial, "shell", "ps -A -o PID,NAME", timeout=30)
    return {int(a): b for a, b in (l.split(None, 1) for l in r.stdout.splitlines()[1:] if len(l.split(None, 1)) == 2)
            if a.isdigit()}


def adb(serial, *args, **kw):
    # Same routing as heat-log.py: $SWIRL_ADB if set, else emu.sh.
    a = os.environ.get("SWIRL_ADB")
    cmd = [a, "-s", serial, *args] if a else [EMU, "adb", *args]
    return subprocess.run(cmd, env={**os.environ, "SWIRL_DEVICE": serial},
                          capture_output=True, text=True, **kw)


CFG = f"/data/misc/perfetto-configs/swirl-sched-{os.getpid()}.cfg"


def record(serial, seconds, trace_path):
    dev = f"/data/misc/perfetto-traces/swirl-sched-{os.getpid()}.pftrace"
    try:
        # The config goes in a file: the Windows adb behind emu.sh drops stdin ("TraceConfig is empty").
        cfg = base64.b64encode((CONFIG % (seconds * 1000)).encode()).decode()
        r = adb(serial, "shell", f"echo {cfg} | base64 -d > {CFG} && perfetto -c {CFG} --txt -o {dev}",
                timeout=seconds + 60)
        if r.returncode:
            sys.exit(f"perfetto failed: {r.stderr.strip() or r.stdout.strip()}")
        # base64, not adb pull: emu.sh runs the Windows adb (Windows paths) and strips CR from stdout.
        r = adb(serial, "shell", f"base64 {dev}", timeout=120)
        data = base64.b64decode(r.stdout) if r.returncode == 0 else b""
        if not data:
            sys.exit(f"pulling the trace failed: {r.stderr.strip() or 'empty answer'}")
        with open(trace_path, "wb") as f:
            f.write(data)
    except subprocess.TimeoutExpired:
        sys.exit("adb timed out while recording or pulling the trace")
    finally:
        adb(serial, "shell", f"rm -f {dev} {CFG}", timeout=20)


def to_text(trace_path):
    tool = os.environ.get("SWIRL_TRACECONV") or shutil.which("traceconv")
    if not tool:
        sys.exit(f"traceconv not found (PATH or $SWIRL_TRACECONV). Raw trace kept: {trace_path}. "
                 f"Convert with `traceconv systrace {trace_path} out.systrace` and parse that text.")
    with tempfile.TemporaryDirectory() as d:
        txt = os.path.join(d, "trace.systrace")
        subprocess.run([tool, "systrace", trace_path, txt], check=True, capture_output=True)
        with open(txt, errors="replace") as f:
            return f.read()


SAMPLE = """\
 camprov-100 (  100) [000] d..2  10.000000: sched_switch: prev_comm=swapper/0 prev_pid=0 prev_prio=120 prev_state=R ==> next_comm=camprov next_pid=100 next_prio=120
 <idle>-0 (-----) [000] ....  10.000000: cpu_frequency: state=2000000 cpu_id=0
 camprov-100 (  100) [000] d..2  10.500000: sched_switch: prev_comm=camprov prev_pid=100 prev_prio=120 prev_state=S ==> next_comm=swapper/0 next_pid=0 next_prio=120
 <idle>-0 (-----) [001] d..2  10.000000: sched_switch: prev_comm=swapper/1 prev_pid=0 prev_prio=120 prev_state=R ==> next_comm=Encoder next_pid=201 next_prio=120
 <idle>-0 (-----) [001] ....  10.000000: cpu_frequency: state=1000000 cpu_id=1
 Encoder-201 (  200) [001] ....  10.500000: cpu_frequency: state=3000000 cpu_id=1
 Encoder-201 (  200) [001] d..2  11.000000: sched_switch: prev_comm=Encoder prev_pid=201 prev_prio=120 prev_state=S ==> next_comm=swapper/1 next_pid=0 next_prio=120
 swapper-0 (  200) [001] d..2  11.000000: sched_switch: prev_comm=treamwizard.irl prev_pid=200 prev_prio=120 prev_state=S ==> next_comm=swapper/1 next_pid=0 next_prio=120
"""


def self_test():
    # cpu0: camprov 0.5 s at 2.0 GHz. cpu1: Encoder 0.5 s at 1.0 GHz + 0.5 s at 3.0 GHz. Span 1.0 s.
    span, usage, comms, tgids, nofreq = parse(SAMPLE)
    assert abs(span - 1.0) < 1e-9, span
    assert abs(usage[(100, "camprov")][0] - 0.5) < 1e-9 and abs(usage[(100, "camprov")][1] - 1.0) < 1e-9
    assert abs(usage[(201, "Encoder")][0] - 1.0) < 1e-9 and abs(usage[(201, "Encoder")][1] - 2.0) < 1e-9
    # Encoder's process is named by its main thread (tid 200, comm of the app), so it lands in the app.
    text = summarise(SAMPLE)
    assert re.search(r"com\.streamwizard\.irl: Encoder\s+1\.000\s+2\.000", text), text
    assert re.search(r"everything else\s+0\.500\s+1\.000", text), text  # camprov: no group entry
    assert group_of("vendor.samsung.hardware.camera.provider", "x", False) == "camera provider"
    assert group_of("ng.hardware.camera.provider"[-15:], "x", False) == "camera provider"
    assert group_of("surfaceflinger", "RenderEngine", False) == "surfaceflinger"
    assert group_of("kworker/0:1", "kworker/0:1", True) == "kernel other"
    assert group_of("irq/12-wlan", "irq/12-wlan", True) == "wifi and network"
    assert nofreq == 0 and "no known frequency: 0.00 CPU-s of 1.50 (0.0%)" in text, text
    # a CPU with no cpu_frequency event: its run time is counted as unknown frequency
    nf = parse(" a-7 (  7) [003] d..2  5.0: sched_switch: prev_comm=x prev_pid=0 prev_prio=1 prev_state=R ==> next_comm=a next_pid=7 next_prio=1\n"
               " a-7 (  7) [003] d..2  6.0: sched_switch: prev_comm=a prev_pid=7 prev_prio=1 prev_state=S ==> next_comm=x next_pid=0 next_prio=1\n")
    assert abs(nf[4] - 1.0) < 1e-9, nf
    assert group_of("vendor.samsung.", "x", False) == CUT_VENDOR
    assert group_of("vendor.samsung.", "x", False) != "camera provider"
    assert group_of("mmc_cmdqd", "mmc_cmdqd", False, unknown=True) == "unknown tgid"
    assert KERNEL_THREAD.match("kworker/u16:3") and KERNEL_THREAD.match("rcu_preempt") and not KERNEL_THREAD.match("RenderThread")
    assert summarise("") == "no scheduler events in the trace"
    # Codec threads get their own table, instance digits folded (SWIRL-479).
    hw = SAMPLE.replace("next_comm=Encoder next_pid=201", "next_comm=vEQimgTxrF_640 next_pid=201").replace("prev_comm=Encoder prev_pid=201", "prev_comm=vEQimgTxrF_640 prev_pid=201")
    t = summarise(hw, {200: "/vendor/bin/hw/media.hwcodec"})
    assert re.search(r"media\.hwcodec: vEQimgTxrF_N\s+1\.000\s+2\.000", t), t
    # Full names from ps replace the cut comm: the provider is found, and listed in the process table.
    named = summarise(SAMPLE, {100: "vendor.samsung.hardware.camera.provider-service_64"})
    assert re.search(r"camera provider\s+0\.500\s+1\.000", named), named
    assert re.search(r"camera\.provider-service_64\s+0\.500\s+1\.000", named), named
    print("self-test ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    serial, path = sys.argv[1], sys.argv[2]
    seconds = int(sys.argv[3]) if len(sys.argv) > 3 else 30
    if seconds:  # 0: summarise the <out.txt>.pftrace that is already there
        record(serial, seconds, path + ".pftrace")
    table = summarise(to_text(path + ".pftrace"), process_names(serial))
    with open(path, "w") as f:
        f.write(table + "\n")
    print(table)


if __name__ == "__main__":
    main()
