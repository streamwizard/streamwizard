#!/usr/bin/env bash
#
# Firewall for the OBS containers on a node. An instance reaches the public
# internet, DNS and the ingest, and nothing on a private network: not the
# node itself, its LAN, the tailnet or other containers.
#
# The rules match the bridges the manager gives its instance networks
# (br-obs-*, src/clients/instance-network.ts), so they cover networks that
# don't exist yet. They live in an nftables table of their own: Docker, ufw and
# Tailscale neither change nor flush it, and Docker can restart freely. A
# systemd unit loads them at boot, before Docker starts.
#
# Usage:
#   sudo bash instance-firewall.sh install   Write and load the rules, now and at every boot
#   sudo bash instance-firewall.sh remove    Unload and delete them
#   bash instance-firewall.sh rules          Print them
#
# See "Instance networks" in the README.

set -euo pipefail
umask 022

TABLE="streamwizard_obs"
RULES_FILE="/etc/streamwizard/obs-instances.nft"
UNIT="streamwizard-obs-firewall.service"
UNIT_FILE="/etc/systemd/system/$UNIT"

log() { echo "[streamwizard] [firewall] $*"; }
die() { echo "[streamwizard] [firewall] ERROR: $*" >&2; exit 1; }

rules() {
  cat <<EOF
# Written by StreamWizard's instance-firewall.sh.

# Where the ingest is: the tailnet. SRT for OBS (9000, and 9010 while two
# ingests run side by side) and the feed of the StreamWizard plugin (7001).
define ingest_net = 100.64.0.0/10
define ingest_ports = { 7001, 9000, 9010 }

define not_public = {
  0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16,
  172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3
}

# Declared first, so this file replaces a table that is already loaded.
table inet $TABLE
delete table inet $TABLE

table inet $TABLE {
  chain allowed {
    # Answers, to the manager and its viewer proxy too.
    ct state established,related accept
    meta l4proto { tcp, udp } th dport 53 accept
    # The address OBS dialled, also when Docker sends it on to a container here.
    meta l4proto udp ct original ip daddr \$ingest_net ct original proto-dst \$ingest_ports accept
  }

  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    iifname != "br-obs-*" accept
    # Within an instance's own network. Docker keeps the networks apart.
    oifname "br-obs-*" accept
    jump allowed
    ip daddr \$not_public reject
    ip6 daddr != 2000::/3 reject
  }

  # The node itself, on any of its addresses.
  chain input {
    type filter hook input priority filter - 10; policy accept;
    iifname != "br-obs-*" accept
    jump allowed
    reject
  }
}
EOF
}

unit() {
  cat <<EOF
[Unit]
Description=Firewall for StreamWizard OBS instances
# nftables.service starts by flushing every rule.
After=nftables.service
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$1 -f $RULES_FILE
ExecReload=$1 -f $RULES_FILE
ExecStop=$1 delete table inet $TABLE

[Install]
WantedBy=multi-user.target
EOF
}

need_root() { [ "$(id -u)" -eq 0 ] || die "Must run as root (sudo bash instance-firewall.sh ...)"; }

install_rules() {
  need_root
  command -v nft >/dev/null || apt-get install -y --no-install-recommends nftables >/dev/null || die "Installing nftables failed."
  local nft tmp
  nft="$(command -v nft)"
  mkdir -p "$(dirname "$RULES_FILE")"
  tmp="$(mktemp "$RULES_FILE.XXXXXX")"
  rules > "$tmp"
  if ! "$nft" -c -f "$tmp"; then
    rm -f "$tmp"
    die "This kernel can't load the rules; nothing changed."
  fi
  chmod 644 "$tmp" # mktemp keeps it to root
  mv "$tmp" "$RULES_FILE"
  unit "$nft" > "$UNIT_FILE"
  systemctl daemon-reload
  systemctl enable "$UNIT" >/dev/null 2>&1
  # A reload swaps the rules in one go.
  systemctl reload-or-restart "$UNIT"
  log "Loaded, and loaded again at every boot. Look: nft list table inet $TABLE"
}

remove_rules() {
  need_root
  if [ -f "$UNIT_FILE" ]; then
    systemctl disable --now "$UNIT" >/dev/null 2>&1 || true
    rm -f "$UNIT_FILE"
    systemctl daemon-reload
  fi
  rm -f "$RULES_FILE"
  rmdir "$(dirname "$RULES_FILE")" 2>/dev/null || true
  # Loaded by hand, or the unit was already stopped.
  nft delete table inet "$TABLE" 2>/dev/null || true
  log "Removed."
}

case "${1:-}" in
  install) install_rules ;;
  remove) remove_rules ;;
  rules) rules ;;
  *) die "Usage: instance-firewall.sh install | remove | rules" ;;
esac
