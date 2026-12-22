#!/usr/bin/env bash
# Tests for core-gates.sh: fake rows through --rows-from-stdin, then the real
# gate for x86_64-unknown-linux-gnu.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
gate="$here/core-gates.sh"
fail=0

base='ffi v0.1.0 (/x/crates/ffi)|MIT
feed-client v0.1.0 (/x/crates/feed-client)|MIT
protocol v0.1.0 (/x/crates/protocol)|MIT
protocol v0.1.0 (/x/crates/protocol)|MIT (*)
plugin-auth v0.1.0 (/x/crates/plugin-auth)|MIT
ureq v3.5.2|MIT OR Apache-2.0
rustls v0.23.46|Apache-2.0 OR ISC OR MIT
subtle v2.6.1|BSD-3-Clause
ring v0.17.14|Apache-2.0 AND ISC'

# expect <pass|fail> <name> <extra rows> [expected message substring]
expect() {
  local want="$1" name="$2" extra="$3" needle="${4:-}" out rc=0
  out="$(printf '%s\n%s\n' "$base" "$extra" | "$gate" --rows-from-stdin 2>&1)" || rc=$?
  if [ "$want" = pass ] && [ "$rc" -ne 0 ]; then
    echo "FAIL: $name: expected pass, got rc=$rc: $out"; fail=1
  elif [ "$want" = fail ] && [ "$rc" -ne 1 ]; then
    echo "FAIL: $name: expected rc=1, got rc=$rc: $out"; fail=1
  elif [ -n "$needle" ] && [[ "$out" != *"$needle"* ]]; then
    echo "FAIL: $name: output lacks '$needle': $out"; fail=1
  else
    echo "ok: $name"
  fi
}

expect pass "clean list" ""
expect fail "workspace crate that is not allowed" 'ingest v0.1.0 (/x/crates/ingest)|MIT' "ingest"
expect fail "workspace crate with a similar name" 'protocol2 v0.1.0 (/x/crates/protocol2)|MIT' "protocol2"
expect fail "allowed workspace crate, wrong licence" 'feed-client v0.1.0 (/x/crates/feed-client)|GPL-2.0-or-later' "feed-client"
expect fail "tokio" 'tokio v1.0.0|MIT' "tokio"
expect fail "tokio-util (prefix)" 'tokio-util v0.7.0|MIT' "tokio-util"
expect fail "aws-lc-sys" 'aws-lc-sys v0.20.0|ISC' "aws-lc-sys"
expect fail "openssl-sys" 'openssl-sys v0.9.0|MIT' "openssl-sys"
expect fail "jni" 'jni v0.21.0|MIT OR Apache-2.0' "jni"
expect pass "openssl-probe allowed" 'openssl-probe v0.2.2|MIT OR Apache-2.0'
expect fail "GPL-3.0-only third party" 'foo v1.0.0|GPL-3.0-only' "GPL-3.0-only"
expect fail "empty licence" 'foo v1.0.0|' "foo"
expect fail "ring licence on another crate" 'foo v1.0.0|Apache-2.0 AND ISC' "foo"
expect fail "ring with another licence" 'ring v0.17.15|Apache-2.0 AND MIT' "ring"
expect fail "near-miss expression" 'foo v1.0.0|MIT OR Apache-2.0 OR BSD-2-Clause' "foo"

# An empty graph must fail.
rc=0
printf '' | "$gate" --rows-from-stdin >/dev/null 2>&1 || rc=$?
if [ "$rc" -eq 1 ]; then echo "ok: empty graph"; else echo "FAIL: empty graph rc=$rc"; fail=1; fi

# The real gate.
if "$gate" --target x86_64-unknown-linux-gnu; then
  echo "ok: real gate"
else
  echo "FAIL: real gate"; fail=1
fi

if [ "$fail" -ne 0 ]; then echo "core-gates-test: FAILED"; exit 1; fi
echo "core-gates-test: all passed"
