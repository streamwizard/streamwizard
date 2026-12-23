#!/bin/bash
# Runs once, on the influxdb volume's first start (DOCKER_INFLUXDB_INIT_MODE
# setup, which already made ingest-nodes): the other buckets of
# packages/metrics/src/buckets.ts, without the prod-only webserver bucket.
set -euo pipefail
for b in rest-api ws-server bot auto-switcher workflow-engine obs-nodes supabase-platform vm-backups proxmox; do
  influx bucket create -n "$b" -o "$DOCKER_INFLUXDB_INIT_ORG" -r "$DOCKER_INFLUXDB_INIT_RETENTION"
done
