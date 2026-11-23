#!/usr/bin/env bash
# T1 port-vocabulary guard, modelled on check-instance-literals.sh.
#
# Fails when a production .ts/.tsx file outside sdk/core/nostr-io/ REDECLARES one
# of the nostr-io seam's own contract names — NostrIo, NostrIoOptions, PoolPort.
# The seam is the single owner of its port vocabulary (T1); a second declaration
# elsewhere is a parallel contract that will drift from the seam it is meant to
# satisfy. A type-only import of the seam's names is unaffected (this matches
# declarations, anchored at the start of the line, not references).
#
# The baseline is the ratcheting migration record, not an endorsement: it may
# only shrink. When a change removes a declaration, lower
# scripts/port-vocabulary-baseline.txt in the same PR.
#
# Format of the baseline rows: path|line|declaration.
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASELINE="$ROOT/scripts/port-vocabulary-baseline.txt"
CURRENT="$(mktemp)"
trap 'rm -f "$CURRENT"' EXIT

# A declaration (`interface X` / `type X`, optionally exported) of a seam-owned
# name, anchored at the start of the line so an import list's `type NostrIo`
# reference is not a redeclaration.
DECL_RE='(export )?(interface|type) (NostrIo|NostrIoOptions|PoolPort)\b'

{
	while IFS= read -r file; do
		while IFS= read -r hit; do
			line="${hit%%:*}"
			text="${hit#*:}"
			decl="$(printf '%s' "$text" | grep -oE "$DECL_RE" | head -1)"
			printf '%s|%s|%s\n' "$file" "$line" "$decl"
		done < <(grep -nE "^[[:space:]]*$DECL_RE" "$ROOT/$file" 2>/dev/null || true)
	done < <(find "$ROOT/platform" "$ROOT/ui" "$ROOT/contextvm" "$ROOT/scripts" "$ROOT/sdk" \
		-type f \( -name '*.ts' -o -name '*.tsx' \) \
		! -name '*.test.ts' ! -name '*.test.tsx' ! -name '*.spec.ts' ! -name '*.spec.tsx' \
		! -path '*/__tests__/*' ! -path "$ROOT/sdk/core/nostr-io/*" \
		-print | sed "s#^$ROOT/##" | sort)
} | sort > "$CURRENT"

CURRENT_TOTAL="$(wc -l < "$CURRENT" | tr -d ' ')"
BASELINE_TOTAL="$(awk -F'|' '!/^#/ && NF {n++} END {print n + 0}' "$BASELINE")"
# A new row is any measured row absent from the baseline. Counting added rows
# (not just the delta) also catches a substitution that keeps the total level.
ADDED_ROWS="$(diff <(grep -v '^#' "$BASELINE") "$CURRENT" 2>/dev/null | grep -c '^>' || true)"

echo "Port-vocabulary redeclarations: $CURRENT_TOTAL (baseline: $BASELINE_TOTAL)"

if [[ "$ADDED_ROWS" -gt 0 ]]; then
	echo ""
	echo "::error::T1 port-vocabulary redeclarations grew by $ADDED_ROWS new row(s) (baseline $BASELINE_TOTAL, current $CURRENT_TOTAL)."
	echo "A production file outside sdk/core/nostr-io/ declares NostrIo/NostrIoOptions/"
	echo "PoolPort. Import the seam's declaration from @sdk/core/nostr-io instead of"
	echo "redeclaring the port contract."
	echo ""
	diff -u <(grep -v '^#' "$BASELINE") "$CURRENT" || true
	exit 1
fi

if [[ "$CURRENT_TOTAL" -lt "$BASELINE_TOTAL" ]]; then
	echo "::notice::Port-vocabulary redeclarations fell. Lower"
	echo "scripts/port-vocabulary-baseline.txt within this PR so the guard ratchets downward."
fi

echo "OK"
