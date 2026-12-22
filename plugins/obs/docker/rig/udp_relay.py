#!/usr/bin/env python3
"""UDP relay of the rig OBS (SWIRL-223): LISTEN -> TARGET, inside the OBS
container.

The local rest-api answers one fixed plugin ingest endpoint,
127.0.0.1:7001 (LIVE_PLUGIN_INGEST_ENDPOINTS), but the rig OBS reaches its
ingest as ingest:7001. This relay listens on 127.0.0.1:7001 in the OBS
container and forwards to ingest:7001, so the plugin connects to exactly
the endpoint the exchange gave it. Test harness only: the plugin has no
"ingest override".

  udp_relay.py --listen 127.0.0.1:7001 --to ingest:7001

Like a NAT: every client source address (host, port) gets its own upstream
socket, so the ingest sees one stable address per plugin client and its
answers go back to the client that sent; a client that restarts with a new
source port gets a new upstream socket. A mapping without traffic for
--idle-s seconds is closed. The target name is resolved again every
--resolve-s seconds (Docker's DNS), so a restarted ingest container with a
new address is followed.

Never logs a payload: only addresses, counts and resolution changes.
Prints `udp relay listening on LISTEN -> TARGET (ADDR)` once it is bound.
"""

import argparse
import selectors
import socket
import sys
import time


def parse_hostport(text):
    """'host:port' -> (host, port); refuses a missing or bad port."""
    host, sep, port = text.rpartition(":")
    if not sep or not host or not port.isdigit() or not 0 < int(port) < 65536:
        raise ValueError(f"expected HOST:PORT, got {text!r}")
    return host.strip("[]"), int(port)


def parse_spec(text):
    """'LISTEN=TARGET' (the entrypoint's SWIRL_RIG_UDP_RELAY) -> two pairs."""
    listen, sep, target = text.partition("=")
    if not sep:
        raise ValueError(f"expected LISTEN=TARGET, got {text!r}")
    return parse_hostport(listen), parse_hostport(target)


def resolve(host, port):
    """The first IPv4 address of host, or None."""
    try:
        infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return None
    return infos[0][4] if infos else None


def log(msg):
    print(f"[udp-relay] {msg}", flush=True)


class Relay:
    def __init__(self, listen, target, idle_s=120.0, resolve_s=2.0, stats_s=30.0):
        self.target_name = target
        self.idle_s = idle_s
        self.resolve_s = resolve_s
        self.stats_s = stats_s
        self.sel = selectors.DefaultSelector()
        self.front = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.front.bind(listen)
        self.front.setblocking(False)
        self.sel.register(self.front, selectors.EVENT_READ, None)
        self.listen = self.front.getsockname()
        self.target = resolve(*target)
        self.next_resolve = time.monotonic() + resolve_s
        self.next_stats = time.monotonic() + stats_s
        # client address -> [upstream socket, last seen (monotonic)]
        self.clients = {}
        self.up = self.down = self.dropped = 0

    def upstream_for(self, client, now):
        entry = self.clients.get(client)
        if entry is None:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.bind(("0.0.0.0", 0))
            s.setblocking(False)
            self.sel.register(s, selectors.EVENT_READ, client)
            entry = [s, now]
            self.clients[client] = entry
            log(f"new client {client[0]}:{client[1]} -> upstream port {s.getsockname()[1]} "
                f"({len(self.clients)} mapping(s))")
        entry[1] = now
        return entry[0]

    def housekeeping(self, now):
        if now >= self.next_resolve:
            self.next_resolve = now + self.resolve_s
            addr = resolve(*self.target_name)
            if addr is not None and addr != self.target:
                log(f"target {self.target_name[0]}:{self.target_name[1]} is now {addr[0]}:{addr[1]} "
                    f"(was {self.target[0] + ':' + str(self.target[1]) if self.target else 'unresolved'})")
                self.target = addr
        for client, (s, seen) in list(self.clients.items()):
            if now - seen > self.idle_s:
                self.sel.unregister(s)
                s.close()
                del self.clients[client]
                log(f"client {client[0]}:{client[1]} idle for {self.idle_s:.0f} s: mapping closed")
        if now >= self.next_stats:
            self.next_stats = now + self.stats_s
            log(f"{len(self.clients)} mapping(s), {self.up} packets up, {self.down} down, {self.dropped} dropped")

    def step(self, timeout=0.5):
        now = time.monotonic()
        for key, _ in self.sel.select(timeout):
            sock, client = key.fileobj, key.data
            try:
                data, src = sock.recvfrom(65535)
            except (BlockingIOError, InterruptedError):
                continue
            except OSError:
                # ICMP port unreachable from a restarting ingest lands here.
                self.dropped += 1
                continue
            if client is None:
                if self.target is None:
                    self.dropped += 1
                    continue
                try:
                    self.upstream_for(src, now).sendto(data, self.target)
                    self.up += 1
                except OSError:
                    self.dropped += 1
            else:
                if self.target is not None and src != self.target:
                    self.dropped += 1  # only the ingest answers a mapping
                    continue
                try:
                    self.front.sendto(data, client)
                    self.down += 1
                except OSError:
                    self.dropped += 1
        self.housekeeping(time.monotonic())

    def run(self):
        t = self.target
        log(f"udp relay listening on {self.listen[0]}:{self.listen[1]} -> "
            f"{self.target_name[0]}:{self.target_name[1]} ({t[0] + ':' + str(t[1]) if t else 'not resolved yet'})")
        while True:
            self.step()


def main(argv):
    ap = argparse.ArgumentParser(prog="udp_relay", description=__doc__.splitlines()[0])
    ap.add_argument("--listen", help="HOST:PORT to listen on")
    ap.add_argument("--to", help="HOST:PORT to forward to (a name is resolved again every --resolve-s)")
    ap.add_argument("--spec", help="LISTEN=TARGET instead of --listen and --to")
    ap.add_argument("--idle-s", type=float, default=120.0)
    ap.add_argument("--resolve-s", type=float, default=2.0)
    a = ap.parse_args(argv)
    try:
        if a.spec:
            listen, target = parse_spec(a.spec)
        elif a.listen and a.to:
            listen, target = parse_hostport(a.listen), parse_hostport(a.to)
        else:
            ap.error("give --listen and --to, or --spec")
    except ValueError as e:
        ap.error(str(e))
    try:
        Relay(listen, target, a.idle_s, a.resolve_s).run()
    except KeyboardInterrupt:
        return 0
    except OSError as e:
        log(f"FAIL: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
