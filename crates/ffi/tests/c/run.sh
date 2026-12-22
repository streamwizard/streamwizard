#!/usr/bin/env bash
# Links C programs against the host libffi.a through swirl_core.h and runs
# them (header_test.c, client_test.c). Builds only the ffi staticlib (debug,
# with the fault-injection feature: client_test.c makes a client fail):
#
#   crates/ffi/tests/c/run.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$root"

target_dir="${CARGO_TARGET_DIR:-$root/target}"
cargo rustc --locked -p ffi --features fault-injection --crate-type staticlib -j "${JOBS:-4}" --quiet

version="$(cargo pkgid -p ffi | sed 's/.*[@#]//')"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# Native libs from `cargo rustc -p ffi --crate-type staticlib -- --print
# native-static-libs` (Linux). libffi.a goes by full path: -lffi would pick
# the system libffi.
cc -std=c11 -Wall -Wextra -Werror -pedantic \
	-I crates/ffi/include \
	-DSWIRL_EXPECTED_CORE_VERSION="\"$version\"" \
	crates/ffi/tests/c/header_test.c \
	"$target_dir/debug/libffi.a" \
	-lgcc_s -lutil -lrt -lpthread -lm -ldl -lc \
	-o "$out/header_test"

cc -std=c11 -Wall -Wextra -Werror -pedantic -D_POSIX_C_SOURCE=200809L \
	-I crates/ffi/include \
	crates/ffi/tests/c/client_test.c \
	"$target_dir/debug/libffi.a" \
	-lgcc_s -lutil -lrt -lpthread -lm -ldl -lc \
	-o "$out/client_test"

"$out/header_test"
"$out/client_test"
