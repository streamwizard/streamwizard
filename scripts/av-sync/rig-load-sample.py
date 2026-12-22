#!/usr/bin/env python3
"""Host load next to a rig OBS during a recording (SWIRL-215).

  rig-load-sample.py <obs container> <cpuset> <out.log> [--interval 5] [--docker docker]

Every interval until SIGTERM: the 1-minute load average, how busy the rig
OBS's CPUs were (all processes on them, from /proc/stat: WSL and Docker
Desktop share one kernel) and how much of that the OBS container itself
used (its cgroup's cpu.stat, read with docker exec). "other" = busy - OBS:
work of other processes on the rig's CPUs, which a cpuset does not keep
away. On SIGTERM it writes a summary line. Reads only; prints no secret.
"""

import argparse
import os
import signal
import subprocess
import sys
import time


def cpu_ids(spec):
    out = []
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            out += list(range(int(a), int(b) + 1))
        elif part:
            out.append(int(part))
    return out


def proc_stat(cpus):
    """(busy, total) jiffies summed over the CPUs."""
    busy = total = 0
    want = {f"cpu{c}" for c in cpus}
    with open("/proc/stat") as f:
        for line in f:
            p = line.split()
            if p and p[0] in want:
                v = [int(x) for x in p[1:9]]
                idle = v[3] + v[4]
                total += sum(v)
                busy += sum(v) - idle
    return busy, total


def obs_usage_us(docker, name):
    try:
        r = subprocess.run([docker, "exec", name, "cat", "/sys/fs/cgroup/cpu.stat"], capture_output=True,
                           text=True, timeout=10)
        for line in r.stdout.splitlines():
            k, _, v = line.partition(" ")
            if k == "usage_usec":
                return int(v)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        pass
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("container")
    ap.add_argument("cpuset")
    ap.add_argument("out")
    ap.add_argument("--interval", type=float, default=5.0)
    ap.add_argument("--docker", default="docker")
    a = ap.parse_args()
    cpus = cpu_ids(a.cpuset)
    if not cpus:
        sys.exit("no CPUs in the cpuset")
    hz = os.sysconf("SC_CLK_TCK")
    rows = []
    stop = {"now": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(now=True))
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    t0 = time.monotonic()
    b0, tot0 = proc_stat(cpus)
    u0 = obs_usage_us(a.docker, a.container)
    w0 = time.monotonic()
    with open(a.out, "w") as f:
        f.write(f"# t_s load1 cpus={a.cpuset} busy_pct obs_pct other_pct (percent of all {len(cpus)} CPUs of the block)\n")
        while not stop["now"]:
            end = time.monotonic() + a.interval
            while not stop["now"] and time.monotonic() < end:
                time.sleep(0.2)
            b1, tot1 = proc_stat(cpus)
            u1 = obs_usage_us(a.docker, a.container)
            w1 = time.monotonic()
            busy = 100.0 * (b1 - b0) / max(1, tot1 - tot0)
            obs = None
            if u0 is not None and u1 is not None and w1 > w0:
                obs = 100.0 * (u1 - u0) / 1e6 / (w1 - w0) / len(cpus)
            load1 = float(open("/proc/loadavg").read().split()[0])
            other = None if obs is None else max(0.0, busy - obs)
            rows.append((w1 - t0, load1, busy, obs, other))
            f.write(f"{w1 - t0:7.1f} {load1:6.2f} {busy:6.1f} {'-' if obs is None else f'{obs:6.1f}'} "
                    f"{'-' if other is None else f'{other:6.1f}'}\n")
            f.flush()
            b0, tot0, u0, w0 = b1, tot1, u1, w1
        if rows:
            def stat(i):
                v = [r[i] for r in rows if r[i] is not None]
                return (sum(v) / len(v), max(v)) if v else (None, None)
            parts = []
            for label, i in (("load1", 1), ("busy %", 2), ("obs %", 3), ("other %", 4)):
                m, x = stat(i)
                parts.append(f"{label} mean {m:.1f} max {x:.1f}" if m is not None else f"{label} -")
            line = f"# summary over {len(rows)} samples, CPUs {a.cpuset}: " + ", ".join(parts)
            f.write(line + "\n")
            print("[av-sync-test] host load: " + line[2:], flush=True)


if __name__ == "__main__":
    main()
