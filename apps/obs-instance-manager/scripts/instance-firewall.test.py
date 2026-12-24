#!/usr/bin/env python3
"""Sends real packets through the rules of instance-firewall.sh.

Builds a node out of network namespaces (gone again afterwards): an instance
and the manager on an instance bridge, another container on a bridge of its
own, and behind the node a host that answers on a public, a LAN, a link-local
and a tailnet address. Every connection is tried without the rules first, so a
refusal is the work of a rule.

Needs Linux, root, iproute2 and nftables:
    sudo python3 instance-firewall.test.py
"""

import os
import socket
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NAMESPACES = ["fwt-node", "fwt-instance", "fwt-manager", "fwt-other", "fwt-world"]

PUBLIC, LAN, LINK_LOCAL, TAILNET = "203.0.113.10", "192.168.50.10", "169.254.169.254", "100.64.0.20"
NODE_TAILNET = "100.64.0.1"  # the node's own; what it publishes there runs in fwt-other
INSTANCE, MANAGER, OTHER = "172.18.0.2", "172.18.0.3", "172.19.0.2"

# from, what, protocol, address, port, reachable with the rules
CHECKS = [
    ("instance", "a public web page", "tcp", PUBLIC, 443, True),
    ("instance", "a public UDP service", "udp", PUBLIC, 5000, True),
    ("instance", "SRT from the ingest", "udp", TAILNET, 9000, True),
    ("instance", "the plugin feed from the ingest", "udp", TAILNET, 7001, True),
    ("instance", "SRT from an ingest container on the node", "udp", NODE_TAILNET, 9000, True),
    ("instance", "DNS on the LAN", "udp", LAN, 53, True),
    ("instance", "DNS on the LAN over TCP", "tcp", LAN, 53, True),
    ("instance", "the manager, on the same network", "tcp", MANAGER, 3000, True),
    ("manager", "OBS in the instance", "tcp", INSTANCE, 4455, True),
    ("other", "the LAN, from another container", "tcp", LAN, 443, True),
    ("instance", "a page on the LAN", "tcp", LAN, 443, False),
    ("instance", "a page on the tailnet", "tcp", TAILNET, 443, False),
    ("instance", "another UDP port on the tailnet", "udp", TAILNET, 5000, False),
    ("instance", "a link-local address", "tcp", LINK_LOCAL, 443, False),
    ("instance", "another container", "tcp", OTHER, 3000, False),
    ("instance", "what the node publishes on its tailnet address", "tcp", NODE_TAILNET, 3000, False),
    ("instance", "the node, on its bridge address", "tcp", "172.18.0.1", 22, False),
    ("instance", "the node, on its LAN address", "tcp", "192.168.50.1", 22, False),
]


def open_socket(proto):
    return socket.socket(socket.AF_INET, socket.SOCK_STREAM if proto == "tcp" else socket.SOCK_DGRAM)


def serve(*listens):
    """Child process: answers "ok" on every proto/address/port until it is killed."""
    import selectors

    selector = selectors.DefaultSelector()
    for proto, address, port in (listen.split(",") for listen in listens):
        s = open_socket(proto)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((address, int(port)))
        if proto == "tcp":
            s.listen()
        selector.register(s, selectors.EVENT_READ, proto)
    print("ready", flush=True)
    while True:
        for key, _ in selector.select():
            if key.data == "tcp":
                connection, _ = key.fileobj.accept()
                connection.sendall(b"ok")
                connection.close()
            else:
                _, sender = key.fileobj.recvfrom(100)
                key.fileobj.sendto(b"ok", sender)


def probe(proto, address, port):
    """Child process: exit code 0 when the other side answers."""
    with open_socket(proto) as s:
        s.settimeout(1)
        try:
            s.connect((address, int(port)))
            if proto == "udp":
                s.send(b"hi")
            sys.exit(0 if s.recv(10) == b"ok" else 1)
        except OSError:
            sys.exit(1)


def sh(command, **kwargs):
    return subprocess.run(command, shell=True, check=True, **kwargs)


def inside(namespace, *args):
    return ["ip", "netns", "exec", f"fwt-{namespace}", *args]


def clean_up():
    for namespace in NAMESPACES:
        subprocess.run(["ip", "netns", "del", namespace], stderr=subprocess.DEVNULL)


def build():
    sh("""set -e
    for ns in %s; do ip netns add $ns; ip -n $ns link set lo up; done
    node() { ip -n fwt-node "$@"; }

    # link <namespace> <its addresses> <bridge>
    link() {
      node link add v-$1 type veth peer name eth0 netns fwt-$1
      node link set v-$1 up
      ip -n fwt-$1 link set eth0 up
      for address in $2; do ip -n fwt-$1 address add $address dev eth0; done
      [ -z "${3:-}" ] || node link set v-$1 master $3
    }
    # The names Docker and the manager give their bridges.
    node link add br-obs-0a1b2c3d type bridge
    node link add br-0123456789ab type bridge
    node link set br-obs-0a1b2c3d up
    node link set br-0123456789ab up
    link instance 172.18.0.2/16 br-obs-0a1b2c3d
    link manager 172.18.0.3/16 br-obs-0a1b2c3d
    link other 172.19.0.2/16 br-0123456789ab
    node address add 172.18.0.1/16 dev br-obs-0a1b2c3d
    node address add 172.19.0.1/16 dev br-0123456789ab
    ip -n fwt-instance route add default via 172.18.0.1
    ip -n fwt-manager route add default via 172.18.0.1
    ip -n fwt-other route add default via 172.19.0.1

    link world "192.168.50.10/24 203.0.113.10/32 169.254.169.254/32 100.64.0.20/32"
    node address add 192.168.50.1/24 dev v-world
    node address add 100.64.0.1/32 dev lo
    ip -n fwt-world route add default via 192.168.50.1
    for address in 203.0.113.10 169.254.169.254 100.64.0.20; do node route add $address via 192.168.50.10; done

    ip netns exec fwt-node sh -c '
      echo 1 > /proc/sys/net/ipv4/ip_forward
      # As on a host with br_netfilter: traffic within a bridge passes the rules too.
      [ ! -e /proc/sys/net/bridge/bridge-nf-call-iptables ] || echo 1 > /proc/sys/net/bridge/bridge-nf-call-iptables
      # Ports published by a container.
      nft "table ip nat { chain prerouting { type nat hook prerouting priority dstnat; ip daddr 100.64.0.1 dnat to 172.19.0.2; }; }"
    '
    """ % " ".join(NAMESPACES))


def listeners():
    """What has to listen where, from CHECKS."""
    at = {
        **dict.fromkeys([PUBLIC, LAN, LINK_LOCAL, TAILNET], "world"),
        **{NODE_TAILNET: "other", OTHER: "other", INSTANCE: "instance", MANAGER: "manager"},
        **{"172.18.0.1": "node", "192.168.50.1": "node"},
    }
    found = {}
    for _, _, proto, address, port, _ in CHECKS:
        bind = OTHER if address == NODE_TAILNET else address
        found.setdefault(at[address], set()).add(f"{proto},{bind},{port}")
    return found


def run_checks(rules_loaded):
    failed = 0
    for source, what, proto, address, port, allowed in CHECKS:
        expected = allowed or not rules_loaded
        got = subprocess.run(inside(source, sys.executable, __file__, "probe", proto, address, str(port))).returncode == 0
        failed += got != expected
        print(f"  {'ok  ' if got == expected else 'FAIL'} {source}: {what} {'answers' if got else 'does not answer'}")
    return failed


def main():
    if os.geteuid() != 0:
        sys.exit("needs root")
    clean_up()
    servers = []
    try:
        build()
        for namespace, listens in listeners().items():
            server = subprocess.Popen(
                inside(namespace, sys.executable, __file__, "serve", *listens), stdout=subprocess.PIPE, text=True
            )
            servers.append(server)
            if server.stdout.readline() != "ready\n":
                sys.exit(f"the server in {namespace} didn't start")

        print("without the rules")
        failed = run_checks(rules_loaded=False)
        rules = subprocess.check_output(["bash", f"{HERE}/instance-firewall.sh", "rules"])
        for _ in range(2):  # loading them again replaces them
            subprocess.run(inside("node", "nft", "-f", "-"), input=rules, check=True)
        print("with the rules")
        failed += run_checks(rules_loaded=True)
    finally:
        for server in servers:
            server.kill()
            server.wait()
        clean_up()
    if failed:
        sys.exit(f"{failed} checks failed")
    print("all good")


if __name__ == "__main__":
    if sys.argv[1:2] == ["serve"]:
        serve(*sys.argv[2:])
    elif sys.argv[1:2] == ["probe"]:
        probe(*sys.argv[2:])
    else:
        main()
