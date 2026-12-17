#!/bin/sh
# Scrape the Supabase privileged-metrics endpoint for inputs.exec.
#
# Reads everything from the environment (the same keys the apps use in
# Doppler), so the secret never shows up on a command line:
#   SUPABASE_URL          https://<project-ref>.supabase.co
#   SUPABASE_SECRET_KEY   Basic auth password (username is always service_role)
#   SUPABASE_METRICS_URL  optional; defaults to
#                         $SUPABASE_URL/customer/v1/privileged/metrics
#
# The endpoint concatenates the output of several exporters (node, postgres,
# gotrue, ...), so # HELP / # TYPE comment lines repeat per metric name —
# telegraf's strict prometheus text parser rejects that ("second HELP line").
# awk keeps only the first HELP/TYPE line per metric and passes everything
# else through untouched.
set -eu

url="${SUPABASE_METRICS_URL:-${SUPABASE_URL%/}/customer/v1/privileged/metrics}"
key="$SUPABASE_SECRET_KEY"

auth=$(printf '%s' "service_role:${key}" | base64 | tr -d '\n')
wget -qO- -T 15 --header="Authorization: Basic ${auth}" "$url" |
  awk '/^# (HELP|TYPE) /{ k=$2" "$3; if (seen[k]++) next } { print }'
