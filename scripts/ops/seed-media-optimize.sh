#!/usr/bin/env bash
# Shrink the seed photos in place (ADR-0036). Needs ImageMagick.
#   scripts/ops/seed-media-optimize.sh /var/www/reckless-seed
# Originals are kept in <dir>/.orig and never overwritten, so a rerun starts
# from the original again.
set -euo pipefail
dir="${1:?usage: seed-media-optimize.sh <dir>}"
mkdir -p "$dir/.orig"
before=0 after=0
for f in "$dir"/*.jpg "$dir"/*.jpeg "$dir"/*.png; do
	[ -e "$f" ] || continue
	name="$(basename "$f")"
	[ -e "$dir/.orig/$name" ] || cp -p "$f" "$dir/.orig/$name"
	src="$dir/.orig/$name"
	tmp="$(mktemp "$dir/.tmp.XXXXXX")"
	convert "$src" -resize '960x960>' -strip -interlace JPEG -sampling-factor 4:2:0 -quality 70 "jpeg:$tmp"
	chmod 644 "$tmp"
	mv "$tmp" "$f"
	before=$((before + $(stat -c %s "$src")))
	after=$((after + $(stat -c %s "$f")))
done
echo "seed media: $((before / 1024)) KB -> $((after / 1024)) KB"
