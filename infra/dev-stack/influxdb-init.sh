#!/bin/bash
# Runs once, on the influxdb volume's first start (DOCKER_INFLUXDB_INIT_MODE
# setup, which already made the workflow-engine bucket): every other bucket of
# packages/metrics/src/buckets.ts except the prod-only webserver bucket, so the
# apps' writes and the dashboards' queries find what they expect.
# vm-backups keeps as long as in scripts/influx-setup.sh: rest-api writes backups of
# months ago with their own date, and Influx refuses what is older than it keeps.
set -euo pipefail
for b in rest-api ws-server bot auto-switcher ingest-nodes obs-nodes supabase-platform vm-backups proxmox; do
  keep="$DOCKER_INFLUXDB_INIT_RETENTION"
  if [ "$b" = vm-backups ]; then keep=400d; fi
  influx bucket create -n "$b" -o "$DOCKER_INFLUXDB_INIT_ORG" -r "$keep"
done
