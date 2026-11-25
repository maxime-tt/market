/**
 * `ui/lists/relative-time.ts` — the "last modified" label for a list card.
 *
 * A kind-30003 list is addressable, so every publish replaces the previous event and the surviving
 * `created_at` is the list's last modification (there is no separate history to read). The label is
 * deliberately coarse and `now` is injectable, so the rendering is deterministic in tests.
 */

/** Ordered from the largest unit down: the first that fits is the one shown. */
const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
	['year', 31_536_000],
	['month', 2_592_000],
	['week', 604_800],
	['day', 86_400],
	['hour', 3_600],
]

/** `Updated 2 hours ago`, `Updated yesterday`, … — never a bare timestamp the reader must parse. */
export function formatUpdatedAt(epochSeconds: number, nowMs: number = Date.now()): string {
	if (!epochSeconds) return 'unknown'
	const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
	const deltaSeconds = Math.round(epochSeconds - nowMs / 1000)

	for (const [unit, secondsPerUnit] of UNITS) {
		if (Math.abs(deltaSeconds) >= secondsPerUnit) return format.format(Math.round(deltaSeconds / secondsPerUnit), unit)
	}

	if (Math.abs(deltaSeconds) >= 60) return format.format(Math.round(deltaSeconds / 60), 'minute')
	return 'just now'
}
