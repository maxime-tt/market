#!/usr/bin/env bash
# T9 kind-constant guard, modelled on check-instance-literals.sh.
#
# Fails when a production .ts/.tsx file under platform/, ui/, contextvm/ or
# scripts/ declares its own exported numeric event-kind constant. T9: ONE
# constant per event kind, declared once under sdk/ and imported everywhere
# else, so a kind cannot drift between a publisher and a reader.
#
# The baseline is the ratcheting migration record, not an endorsement: it may
# only shrink. When a change removes a constant, lower
# scripts/kind-constants-baseline.txt in the same PR.
#
# Format of the baseline rows: path|line|name=value.
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASELINE="$ROOT/scripts/kind-constants-baseline.txt"
CURRENT="$(mktemp)"
trap 'rm -f "$CURRENT"' EXIT

# An EXPORTED numeric kind constant whose RHS is a bare kind from the T9 set
# (1023/1024/1025, 1440-1449, 1450, 30024/30025, 30402/30405/30406/30408) — not
# an identifier, a cast or an expression. `[^=]*` keeps the match on one
# assignment and `[^0-9]|$` stops `30402` inside a longer number.
KIND_RE='^[[:space:]]*export const [A-Za-z0-9_]+[^=]*=[[:space:]]*(1023|1024|1025|144[0-9]|1450|30024|30025|30402|30405|30406|30408)([^0-9]|$)'

{
	while IFS= read -r file; do
		while IFS= read -r hit; do
			line="${hit%%:*}"
			text="${hit#*:}"
			name="$(printf '%s\n' "$text" | sed -E 's/^[[:space:]]*export const ([A-Za-z0-9_]+).*/\1/')"
			value="$(printf '%s\n' "$text" | sed -E 's/.*=[[:space:]]*([0-9]+).*/\1/')"
			printf '%s|%s|%s=%s\n' "$file" "$line" "$name" "$value"
		done < <(grep -nE "$KIND_RE" "$ROOT/$file" 2>/dev/null || true)
	done < <(find "$ROOT/platform" "$ROOT/ui" "$ROOT/contextvm" "$ROOT/scripts" \
		-type f \( -name '*.ts' -o -name '*.tsx' \) \
		! -name '*.test.ts' ! -name '*.test.tsx' ! -name '*.spec.ts' ! -name '*.spec.tsx' \
		! -path '*/__tests__/*' -print | sed "s#^$ROOT/##" | sort)
} | sort > "$CURRENT"

CURRENT_TOTAL="$(wc -l < "$CURRENT" | tr -d ' ')"
BASELINE_TOTAL="$(awk -F'|' '!/^#/ && NF {n++} END {print n + 0}' "$BASELINE")"
# A new row is any measured row absent from the baseline. Counting added rows
# (not just the delta) also catches a substitution that keeps the total level.
ADDED_ROWS="$(diff <(grep -v '^#' "$BASELINE") "$CURRENT" 2>/dev/null | grep -c '^>' || true)"

echo "Kind-constant declarations: $CURRENT_TOTAL (baseline: $BASELINE_TOTAL)"

if [[ "$ADDED_ROWS" -gt 0 ]]; then
	echo ""
	echo "::error::T9 kind-constant declarations grew by $ADDED_ROWS new row(s) (baseline $BASELINE_TOTAL, current $CURRENT_TOTAL)."
	echo "A production file under platform/, ui/, contextvm/ or scripts/ declares its own"
	echo "numeric event-kind constant. Import the single sdk/ declaration instead"
	echo "(T9: one constant per event kind)."
	echo ""
	diff -u <(grep -v '^#' "$BASELINE") "$CURRENT" || true
	exit 1
fi

if [[ "$CURRENT_TOTAL" -lt "$BASELINE_TOTAL" ]]; then
	echo "::notice::Kind-constant declarations fell. Lower"
	echo "scripts/kind-constants-baseline.txt within this PR so the guard ratchets downward."
fi

echo "OK"
