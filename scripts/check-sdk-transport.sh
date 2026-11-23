#!/usr/bin/env bash
# T2/A4 sdk-transport guard, modelled on check-instance-literals.sh.
#
# Fails when a production .ts/.tsx file under sdk/ constructs or imports a raw
# relay transport — `new SimplePool`, `new RelayPool`, `new NDK(`, `Relay.connect(`,
# `nostr-tools/pool` or `applesauce-relay` — outside sdk/core/nostr-io/ (the seam
# that owns the transport) and any evidence/ tree.
#
# A capability under sdk/ is NDK-free (and transport-free): it reaches the network
# only through the nostr-io port, so the seam is the single place a provider can
# be selected. A transport constructed in a capability re-couples that capability
# to the vendor and defeats the port (T2/A4).
#
# The baseline may only shrink. When a change removes a transport, lower
# scripts/sdk-transport-baseline.txt in the same PR.
#
# Format of the baseline rows: path|line|pattern.
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASELINE="$ROOT/scripts/sdk-transport-baseline.txt"
CURRENT="$(mktemp)"
trap 'rm -f "$CURRENT"' EXIT

# A raw relay transport, either constructed (new …) or named as an import
# specifier. The seam (sdk/core/nostr-io/) is the one owner.
TRANSPORT_RE='new SimplePool|new RelayPool|new NDK\(|Relay\.connect\(|nostr-tools/pool|applesauce-relay'

{
	while IFS= read -r file; do
		while IFS= read -r hit; do
			line="${hit%%:*}"
			text="${hit#*:}"
			pattern="$(printf '%s' "$text" | grep -oE "$TRANSPORT_RE" | head -1)"
			printf '%s|%s|%s\n' "$file" "$line" "$pattern"
		done < <(grep -nE "$TRANSPORT_RE" "$ROOT/$file" 2>/dev/null || true)
	done < <(find "$ROOT/sdk" \
		-type f \( -name '*.ts' -o -name '*.tsx' \) \
		! -name '*.test.ts' ! -name '*.test.tsx' ! -name '*.spec.ts' ! -name '*.spec.tsx' \
		! -path '*/__tests__/*' ! -path "$ROOT/sdk/core/nostr-io/*" ! -path '*/evidence/*' \
		-print | sed "s#^$ROOT/##" | sort)
} | sort > "$CURRENT"

CURRENT_TOTAL="$(wc -l < "$CURRENT" | tr -d ' ')"
BASELINE_TOTAL="$(awk -F'|' '!/^#/ && NF {n++} END {print n + 0}' "$BASELINE")"
# A new row is any measured row absent from the baseline. Counting added rows
# (not just the delta) also catches a substitution that keeps the total level.
ADDED_ROWS="$(diff <(grep -v '^#' "$BASELINE") "$CURRENT" 2>/dev/null | grep -c '^>' || true)"

echo "sdk/ raw-transport sites outside the seam: $CURRENT_TOTAL (baseline: $BASELINE_TOTAL)"

if [[ "$ADDED_ROWS" -gt 0 ]]; then
	echo ""
	echo "::error::T2/A4 sdk/ transport sites grew by $ADDED_ROWS new row(s) (baseline $BASELINE_TOTAL, current $CURRENT_TOTAL)."
	echo "A capability under sdk/ constructs or imports a raw relay transport. Route the"
	echo "I/O through the nostr-io port (sdk/core/nostr-io/) instead — the seam is the"
	echo "single place a transport provider is selected."
	echo ""
	diff -u <(grep -v '^#' "$BASELINE") "$CURRENT" || true
	exit 1
fi

if [[ "$CURRENT_TOTAL" -lt "$BASELINE_TOTAL" ]]; then
	echo "::notice::sdk/ transport sites fell. Lower"
	echo "scripts/sdk-transport-baseline.txt within this PR so the guard ratchets downward."
fi

echo "OK"
