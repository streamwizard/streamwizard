#!/usr/bin/env bash
# Tests cross-folder-tests.sh in a throwaway repository, and that the workflows
# always run it.
#
# Usage: .github/scripts/cross-folder-tests.test.sh
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
workflows="$scripts/../workflows"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failures=0

report() { # <ok?> <case> [output]
  if [ "$1" = yes ]; then
    echo "ok   $2"
  else
    echo "FAIL $2"
    printf '%s\n' "${3:-}"
    failures=$((failures + 1))
  fi
}

mkdir -p "$tmp/repo/.github/scripts" "$tmp/bin"
cp "$scripts/cross-folder-tests.sh" "$tmp/repo/.github/scripts/"
cat >"$tmp/bin/bun" <<'BUN'
#!/usr/bin/env bash
echo "RAN in ${PWD#"$REPO"/}: bun $*"
[ "$PWD" != "$REPO/${FAILS:-}" ]
BUN
chmod +x "$tmp/bin/bun"
cd "$tmp/repo"
git init -q

file() { mkdir -p "$(dirname "$1")" && cat >"$1"; }
found() { git add -A && .github/scripts/cross-folder-tests.sh 2>&1; }

finds() { # <yes|no> <case> <test file>
  local got=no
  if grep -qxF "$3" <<<"$(found || true)"; then got=yes; fi
  if [ "$got" = "$1" ]; then report yes "$2"; else report no "$2" "wanted $1, got $got: $3"; fi
}

if found >"$tmp/out"; then report no "nothing found is an error"; else report yes "nothing found is an error"; fi

file packages/a/src/sql.test.ts <<<'const dir = join(import.meta.dir, "../../../supabase/migrations");'
finds yes "a path in one piece" packages/a/src/sql.test.ts
file packages/a/src/lib/root.test.ts <<'TS'
const root = `${import.meta.dir}/../../../..`;
TS
finds yes "a path in a template" packages/a/src/lib/root.test.ts
file apps/b/src/page.test.tsx <<<"const root = join(import.meta.dir, '..', '..', '..', 'mobile');"
finds yes "a path in parts" apps/b/src/page.test.tsx
file packages/a/src/lib/own.test.ts <<<'const own = join(import.meta.dir, "../../assets");'
finds no "a path that stays in the package" packages/a/src/lib/own.test.ts
file packages/a/src/url.test.ts <<<'expect(clean("s/inter/../../../../etc")).toBe(null);'
finds no "dots in the middle of another path" packages/a/src/url.test.ts

file packages/a/src/lib/replay.ts <<<'export const DIR = join(import.meta.dir, "../../../../supabase");'
file packages/a/src/lib/tables.ts <<<'import { DIR } from "./replay";'
file packages/a/src/direct.test.ts <<<'import { DIR } from "./lib/replay";'
file packages/a/src/deep/through.test.ts <<<'import { tables } from "../lib/tables";'
file packages/c/src/other.test.ts <<<'import { DIR } from "./replay";'
finds yes "a test of a file that reads outside" packages/a/src/direct.test.ts
finds yes "also through another file" packages/a/src/deep/through.test.ts
finds no "a file with the same name in another package" packages/c/src/other.test.ts

out="$(REPO="$PWD" PATH="$tmp/bin:$PATH" .github/scripts/cross-folder-tests.sh --run)"
if grep -qxF "RAN in apps/b: bun test --isolate ./src/page.test.tsx" <<<"$out" &&
  grep -qE "^RAN in packages/a: bun test --isolate .*\./src/direct\.test\.ts" <<<"$out"; then
  report yes "run: every test, from its own folder"
else
  report no "run: every test, from its own folder" "$out"
fi
if out="$(REPO="$PWD" FAILS=apps/b PATH="$tmp/bin:$PATH" .github/scripts/cross-folder-tests.sh --run)"; then
  report no "run: a red test fails" "$out"
elif grep -q "RAN in packages/a" <<<"$out"; then
  report yes "run: a red test fails, after the others ran"
else
  report no "run: the others still run" "$out"
fi

# --- the workflows ---
job() { awk '$0 == "  cross-folder:" { on = 1; next } /^  [a-z]/ { on = 0 } on' "$workflows/$1"; }
for workflow in ci.yml staging-check.yml; do
  if grep -qF "uses: ./.github/workflows/cross-folder-check.yml" <<<"$(job "$workflow")" && ! grep -qE "^    (if|needs):" <<<"$(job "$workflow")"; then
    report yes "$workflow always runs them"
  else
    report no "$workflow always runs them" "$(job "$workflow")"
  fi
done
if grep -qE "^    needs: \[.*\bcross-folder\b" "$workflows/ci.yml"; then report yes "ci-ok waits for them"; else report no "ci-ok waits for them"; fi

if [ "$failures" -gt 0 ]; then
  echo "$failures case(s) failed."
  exit 1
fi
