/**
 * Fake Auctions: the settings and the schedule they turn into (ADR-0078).
 *
 * Pure: no clock, no network, no randomness of its own. The server passes in
 * `now` and a random source, so a test can pin both.
 *
 * A run is `count` lots. Each lot gets one of the chosen durations, mixed so
 * every chosen duration shows up about as often as the others, in a shuffled
 * order. Start times are spread evenly across the time span: the first lot
 * starts straight away and the last one starts at the end of the span. A span
 * of 0 starts them all now, a few seconds apart.
 */

import { FAKE_LOT_ITEMS, type FakeLotItem } from './lots'

/** The durations an owner can pick, shortest first. */
export const DURATION_CHOICES = [
	{ seconds: 5 * 60, label: '5 min' },
	{ seconds: 7 * 60, label: '7 min' },
	{ seconds: 15 * 60, label: '15 min' },
	{ seconds: 30 * 60, label: '30 min' },
	{ seconds: 3600, label: '1 hour' },
	{ seconds: 6 * 3600, label: '6 hours' },
	{ seconds: 24 * 3600, label: '24 hours' },
	{ seconds: 48 * 3600, label: '48 hours' },
] as const

/** The time spans an owner can spread the starts over. */
export const SPAN_CHOICES = [
	{ seconds: 0, label: 'All now' },
	{ seconds: 3600, label: '1 hour' },
	{ seconds: 3 * 3600, label: '3 hours' },
	{ seconds: 9 * 3600, label: '9 hours' },
	{ seconds: 24 * 3600, label: '24 hours' },
	{ seconds: 3 * 24 * 3600, label: '3 days' },
	{ seconds: 7 * 24 * 3600, label: '7 days' },
] as const

export const MIN_COUNT = 1
export const MAX_COUNT = 100
/** Seconds between lots when the span is 0, so the chain is not handed them all in one block. */
export const ALL_NOW_GAP_SEC = 3

export interface FakeAuctionSettings {
	/** How many lots to run. */
	count: number
	/** Which durations to mix, in seconds; each must be one of DURATION_CHOICES. */
	durations: number[]
	/** Spread the starts over this many seconds; one of SPAN_CHOICES. */
	spanSec: number
}

/** 21 lots, five durations from 5 minutes to 48 hours, over the next 9 hours. */
export const DEFAULT_SETTINGS: FakeAuctionSettings = {
	count: 21,
	durations: [5 * 60, 7 * 60, 15 * 60, 3600, 48 * 3600],
	spanSec: 9 * 3600,
}

const DURATION_SET: ReadonlySet<number> = new Set(DURATION_CHOICES.map((choice) => choice.seconds))
const SPAN_SET: ReadonlySet<number> = new Set(SPAN_CHOICES.map((choice) => choice.seconds))

/** The settings, checked, or the first problem in plain words. */
export function parseSettings(raw: unknown): { ok: true; settings: FakeAuctionSettings } | { ok: false; error: string } {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Settings are missing.' }
	const r = raw as Record<string, unknown>
	const count = r.count
	if (typeof count !== 'number' || !Number.isInteger(count) || count < MIN_COUNT || count > MAX_COUNT) {
		return { ok: false, error: `Pick between ${MIN_COUNT} and ${MAX_COUNT} auctions.` }
	}
	if (!Array.isArray(r.durations) || r.durations.length === 0) return { ok: false, error: 'Pick at least one duration.' }
	const durations = [...new Set(r.durations)]
	if (!durations.every((d): d is number => typeof d === 'number' && DURATION_SET.has(d))) {
		return { ok: false, error: 'One of the durations is not on the list.' }
	}
	if (typeof r.spanSec !== 'number' || !SPAN_SET.has(r.spanSec)) return { ok: false, error: 'Pick a time span from the list.' }
	return { ok: true, settings: { count, durations: durations.sort((a, b) => a - b), spanSec: r.spanSec } }
}

export interface PlannedLot {
	/** The lot's `d` and `auction_id`: `fake-<slug>-<run>-<n>`. */
	d: string
	slug: string
	title: string
	description: string
	category: string
	startPrice: number
	minIncrement: number
	durationSec: number
	/** When the server publishes it (unix seconds); the lot runs from then. */
	startAt: number
}

/** A random number in [0, 1). */
export type Random = () => number

function shuffle<T>(items: T[], random: Random): T[] {
	for (let i = items.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1))
		;[items[i], items[j]] = [items[j], items[i]]
	}
	return items
}

/** `count` durations, each chosen one about equally often, in a random order. */
export function mixDurations(durations: readonly number[], count: number, random: Random): number[] {
	const out: number[] = []
	while (out.length < count) out.push(...shuffle([...durations], random))
	return shuffle(out.slice(0, count), random)
}

/** Start times: the first now, the last at the end of the span, evenly between. */
export function startTimes(count: number, spanSec: number, now: number): number[] {
	if (spanSec <= 0 || count === 1) return Array.from({ length: count }, (_, i) => now + i * ALL_NOW_GAP_SEC)
	const step = spanSec / (count - 1)
	return Array.from({ length: count }, (_, i) => now + Math.round(i * step))
}

/** A short run id from the clock, so two runs never share a lot id. */
export function runId(now: number): string {
	return now.toString(36)
}

/**
 * The run's lots, in start order. The 21 items are shuffled and reused when
 * `count` is larger (a repeat gets "No. 2" in its title). Opening prices vary
 * between 60% and 140% of the item's own, and the minimum raise is 3%.
 */
export function buildPlan(
	settings: FakeAuctionSettings,
	now: number,
	random: Random,
	items: readonly FakeLotItem[] = FAKE_LOT_ITEMS,
): PlannedLot[] {
	const starts = startTimes(settings.count, settings.spanSec, now)
	const durations = mixDurations(settings.durations, settings.count, random)
	const run = runId(now)
	let deck: FakeLotItem[] = []
	const used = new Map<string, number>()
	return starts.map((startAt, i) => {
		if (deck.length === 0) deck = shuffle([...items], random)
		const item = deck.pop()!
		const round = (used.get(item.slug) ?? 0) + 1
		used.set(item.slug, round)
		const startPrice = Math.max(21, Math.round(item.startPrice * (0.6 + random() * 0.8)))
		return {
			d: `fake-${item.slug}-${run}-${i + 1}`.slice(0, 64),
			slug: item.slug,
			title: round > 1 ? `${item.title} No. ${round}` : item.title,
			description: item.description,
			category: item.category,
			startPrice,
			minIncrement: Math.max(1, Math.round(startPrice * 0.03)),
			durationSec: durations[i],
			startAt,
		}
	})
}

/** "5 min", "1 hour", "48 hours", or a plain count of minutes. */
export function durationLabel(seconds: number): string {
	return DURATION_CHOICES.find((choice) => choice.seconds === seconds)?.label ?? `${Math.round(seconds / 60)} min`
}

export interface PlanSummary {
	/** Seconds between one lot's start and the next. */
	gapSec: number
	/** When the last lot starts, and the latest any lot can end (unix seconds). */
	lastStartAt: number
	doneBy: number
	/** How many lots get each duration. When it doesn't divide evenly, which durations get one more is random on the day. */
	mix: { seconds: number; count: number }[]
}

/** What a run would do, for the page to show before Start. */
export function planSummary(settings: FakeAuctionSettings, now: number): PlanSummary {
	const starts = startTimes(settings.count, settings.spanSec, now)
	const each = Math.floor(settings.count / settings.durations.length)
	const extra = settings.count % settings.durations.length
	const longest = Math.max(...settings.durations)
	return {
		gapSec: starts.length > 1 ? starts[1] - starts[0] : 0,
		lastStartAt: starts[starts.length - 1],
		doneBy: starts[starts.length - 1] + longest,
		mix: settings.durations.map((seconds, i) => ({ seconds, count: each + (i < extra ? 1 : 0) })),
	}
}
