/**
 * `arenaParams.test.ts` — Item 7's app half: **newest REACHABLE wins**.
 *
 * ## The hole this closes
 *
 * The selector's ordering rule used to be RECENCY alone: without a pin it took
 * the generation whose newest event had the largest `created_at`. A foreign,
 * self-consistent generation therefore won — the relay census's `34600`-vs-`5100`
 * case is exactly that: a retired chain, at a taller anchor and a later
 * timestamp, outranking the live one.
 *
 * The chain now carries `prevParamsVersion` (the **link** — the digest of the
 * generation this one supersedes; it is NOT part of the generation id). A
 * candidate is adoptable only if `candidate.prevParamsVersion === heldGeneration`.
 * Nothing that links to the held generation means the held terms are kept and
 * the candidate is refused — never a fall back to recency.
 *
 * The three cases, named:
 *  (i)   `prev` matches                  -> adopt;
 *  (ii)  `prev` present but different    -> refuse (the foreign generation);
 *  (iii) `prev` absent, with held set    -> refuse (a publisher older than the
 *                                            change emits no `prev`), unless it
 *                                            is the very first generation.
 *
 * ## Cold start (the case that made this item necessary)
 *
 * A cold load holds nothing, so case (i) can never match and recency would be
 * the only rule. The chosen behaviour: adopt the newest only if **no generation
 * claims a predecessor at all** (a chain from before this change); otherwise
 * refuse to auto-follow and require the operator to seed the pin once. "Held" is
 * persisted in the app's settings store, `AppSettings.arenaParamsHeldVersion`,
 * alongside the existing `arenaParamsVersion` pin (see the last describe block).
 *
 * ## What this does NOT do
 *
 * The lineage field is set by the same roster that signed the event, so a hostile
 * generation that knows the digest it is replacing can still forge a valid link.
 * Lineage makes adoption traceable and non-accidental — it defeats the recency
 * takeover — but it is **not** a substitute for the roster check.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools'

import { AppSettingsSchema } from '@sdk/config/schemas/app'
import { ARENA_PARAMS_KIND } from '@sdk/commerce/auctions/constants'
import {
	ARENA_PARAMS_REFUSAL_BAD_SIGNATURE,
	ARENA_PARAMS_REFUSAL_PREV_ABSENT,
	ARENA_PARAMS_REFUSAL_PREV_MISMATCH,
	ARENA_PARAMS_REFUSAL_UNSEEDED,
	parseArenaParamsEvent,
	parseArenaParamsReadings,
	selectNewestArenaParams,
	type ArenaParamsEventLike,
} from '@sdk/commerce/auctions/arena'

// =========================================================================
// Fixtures — one key, self-consistent rosters, real signatures
//
// Every event is signed by a key that IS on the roster it carries, so the
// roster check passes: that is the "self-consistent foreign event" the census
// saw, and it is why lineage — not the roster — is what this file tests.
// =========================================================================

const SK = new Uint8Array(32).fill(23)
const PUB = getPublicKey(SK)

const hex = (seed: string, length = 64): string => seed.repeat(Math.ceil(length / seed.length)).slice(0, length)

/** Generations, by the digest the chain would publish as `params_version`. */
const V0 = hex('0')
const V1 = hex('1')
const V2 = hex('2')
const FOREIGN = hex('f')
const UNRELATED = hex('e')

let clock = 1_800_000_000

interface GenerationSpec {
	version: string
	/** The link: the digest of the generation this one supersedes. Omitted = no predecessor. */
	prev?: string | null
	height?: number
	createdAt?: number
	groupKey?: string
	/** The committed mint URL (`mint_url`). Omitted = the field is absent. */
	mintUrl?: string | null
	/** The advertised dial-able origin (`mint_origin`). `unknown` so a bad type can be modelled. */
	mintOrigin?: unknown
}

function paramsEvent(spec: GenerationSpec): ArenaParamsEventLike {
	const height = spec.height ?? 100
	const content: Record<string, unknown> = {
		schema: 'arena.params.v1',
		height,
		app_hash: hex('a'),
		params_version: spec.version,
		group_key: spec.groupKey ?? `03${hex('b')}`,
		validators: [{ pubkey: PUB, name: 'Validator 1', index: 1 }],
	}
	if (spec.prev !== undefined && spec.prev !== null) content.prev_params_version = spec.prev
	if (spec.mintUrl !== undefined) content.mint_url = spec.mintUrl
	if (spec.mintOrigin !== undefined) content.mint_origin = spec.mintOrigin
	return finalizeEvent(
		{
			kind: ARENA_PARAMS_KIND,
			created_at: spec.createdAt ?? clock++,
			tags: [
				['height', String(height)],
				['hash', hex('a')],
				['p', PUB],
			],
			content: JSON.stringify(content),
		},
		SK,
	) as unknown as ArenaParamsEventLike
}

// =========================================================================
// 1. The link is parsed, and it is not the generation id
// =========================================================================

describe('prevParamsVersion — the link, not the generation id', () => {
	test('parses prev_params_version from the content', () => {
		const parsed = parseArenaParamsEvent(paramsEvent({ version: V1, prev: V0, height: 200 }))
		expect(parsed.prevParamsVersion).toBe(V0)
		// The generation id is still the digest of THIS generation's terms. A
		// reader that folded the link into it would make every generation unique
		// even when its terms are unchanged.
		expect(parsed.paramsVersion).toBe(V1)
	})

	test('is null for the first generation, which has no predecessor', () => {
		expect(parseArenaParamsEvent(paramsEvent({ version: V0 })).prevParamsVersion).toBeNull()
	})
})

// =========================================================================
// 2. The three cases, by name
// =========================================================================

describe('selectNewestArenaParams — newest REACHABLE wins', () => {
	test('(i) a newer generation whose prev is the held generation is adopted', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const successor = paramsEvent({ version: V1, prev: V0, height: 200, createdAt: 2_000 })
		for (const order of [
			[held, successor],
			[successor, held],
		]) {
			const selection = selectNewestArenaParams(order, { heldVersion: V0 })
			expect(selection.params?.eventId).toBe(successor.id)
			expect(selection.refusal).toBeUndefined()
		}
	})

	test('(ii) a newer UNRELATED generation is refused and the held terms kept', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const foreign = paramsEvent({ version: FOREIGN, prev: UNRELATED, height: 34600, createdAt: 9_999 })

		const selection = selectNewestArenaParams([held, foreign], { heldVersion: V0 })

		// The held generation is still on the relay, so the read keeps returning
		// its terms: the app goes on bidding on what it already trusts.
		expect(selection.params?.eventId).toBe(held.id)
		expect(selection.params?.paramsVersion).toBe(V0)
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_PREV_MISMATCH)
		// The refusal is recorded against the event that was refused, by name.
		expect(
			selection.refusals.some((entry) => entry.eventId === foreign.id && entry.refusal === ARENA_PARAMS_REFUSAL_PREV_MISMATCH),
		).toBe(true)
	})

	// THE CENSUS CASE, reproduced. Measured on the live relay 2026-12-04: a dead
	// generation at anchor height 34600 against the live chain's 5100. Recency
	// alone adopts the foreign one; lineage refuses it.
	test('(ii) the census’s 34600-vs-5100 case is refused, not adopted', () => {
		const foreign = paramsEvent({ version: FOREIGN, prev: UNRELATED, height: 34600, createdAt: 9_999 })
		// The held generation is NOT among the events (a read limited to the
		// newest few can miss it). There is then no terms reading to return — the
		// caller keeps its own persisted terms — but the foreign generation must
		// still be refused, not adopted by recency.
		const selection = selectNewestArenaParams([foreign], { heldVersion: V0 })
		expect(selection.params).toBeNull()
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_PREV_MISMATCH)
	})

	test('(iii) a generation with NO prev, while one is held, is refused', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const unlinked = paramsEvent({ version: FOREIGN, height: 9999, createdAt: 9_999 })

		const selection = selectNewestArenaParams([held, unlinked], { heldVersion: V0 })

		expect(selection.params?.eventId).toBe(held.id)
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_PREV_ABSENT)
		expect(
			selection.refusals.some((entry) => entry.eventId === unlinked.id && entry.refusal === ARENA_PARAMS_REFUSAL_PREV_ABSENT),
		).toBe(true)
	})

	test('with no reachable successor, the held generation keeps being read', () => {
		const older = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const newer = paramsEvent({ version: V0, height: 150, createdAt: 1_500 })
		const selection = selectNewestArenaParams([older, newer], { heldVersion: V0 })
		expect(selection.params?.height).toBe(150)
		expect(selection.refusal).toBeUndefined()
	})

	test('the newest reachable successor wins when two generations both link to the held one', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const olderSucc = paramsEvent({ version: V1, prev: V0, height: 150, createdAt: 1_100 })
		const newerSucc = paramsEvent({ version: V2, prev: V0, height: 200, createdAt: 1_200 })
		const selection = selectNewestArenaParams([held, olderSucc, newerSucc], { heldVersion: V0 })
		expect(selection.params?.eventId).toBe(newerSucc.id)
	})
})

// =========================================================================
// 3. Cold start — the app holds nothing
// =========================================================================

describe('selectNewestArenaParams — cold start', () => {
	test('a lone first generation (no predecessor) is adoptable', () => {
		const first = paramsEvent({ version: V0, height: 100 })
		const selection = selectNewestArenaParams([first])
		expect(selection.params?.eventId).toBe(first.id)
	})

	test('a chain from before lineage (no generation claims a predecessor) is followed by recency', () => {
		const older = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const newer = paramsEvent({ version: V1, height: 200, createdAt: 2_000 })
		for (const order of [
			[older, newer],
			[newer, older],
		]) {
			const selection = selectNewestArenaParams(order)
			expect(selection.params?.eventId).toBe(newer.id)
		}
	})

	test('a chain WITH links refuses to auto-follow: the operator must seed the pin once', () => {
		const first = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const successor = paramsEvent({ version: V1, prev: V0, height: 200, createdAt: 2_000 })
		const selection = selectNewestArenaParams([first, successor])
		// Recency would take `successor` here. Choosing it would be choosing "the
		// newest stranger" on the strength of an embedded roster — the takeover
		// this item exists to stop. So the read refuses and asks for a seed.
		expect(selection.params).toBeNull()
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_UNSEEDED)
	})
})

// =========================================================================
// 4. The pin is an override, applied after the lineage rule
// =========================================================================

describe('selectNewestArenaParams — the pin stays an operator override', () => {
	test('the pin keeps the held generation when a reachable successor exists', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const successor = paramsEvent({ version: V1, prev: V0, height: 200, createdAt: 2_000 })
		const selection = selectNewestArenaParams([held, successor], { heldVersion: V0, expectVersion: V0 })
		expect(selection.params?.eventId).toBe(held.id)
	})

	test('the pin can adopt a generation lineage would refuse — the manual brake', () => {
		const held = paramsEvent({ version: V0, height: 100, createdAt: 1_000 })
		const foreign = paramsEvent({ version: FOREIGN, prev: UNRELATED, height: 34600, createdAt: 9_999 })
		const selection = selectNewestArenaParams([held, foreign], { heldVersion: V0, expectVersion: FOREIGN })
		expect(selection.params?.eventId).toBe(foreign.id)
		// Nothing was refused in the end: the operator adopted it. The health view
		// must not report `foreign` as a refused event when the pin chose it.
		expect(selection.refusals).toEqual([])
		expect(selection.refusal).toBeUndefined()
	})

	test('a pin that matches nothing still refuses rather than guessing', () => {
		const held = paramsEvent({ version: V0 })
		const selection = selectNewestArenaParams([held], { heldVersion: V0, expectVersion: V2 })
		expect(selection.params).toBeNull()
	})
})

// =========================================================================
// 5. The chain's advertised dial-able origin — `mint_origin`
// =========================================================================

describe('mint_origin — the chain’s advertised dial-able origin', () => {
	test('an http(s) origin is kept, trimmed', () => {
		const parsed = parseArenaParamsEvent(paramsEvent({ version: V1, mintOrigin: '  https://mint.example  ' }))
		expect(parsed.terms.mint_origin).toBe('https://mint.example')
	})

	test('a non-http(s) origin is refused, never guessed at', () => {
		expect(parseArenaParamsEvent(paramsEvent({ version: V1, mintOrigin: 'ftp://x' })).terms.mint_origin).toBeNull()
		expect(parseArenaParamsEvent(paramsEvent({ version: V1, mintOrigin: 'not a url' })).terms.mint_origin).toBeNull()
	})

	test('a non-string origin is null', () => {
		expect(parseArenaParamsEvent(paramsEvent({ version: V1, mintOrigin: 3338 })).terms.mint_origin).toBeNull()
	})

	test('an absent origin is null (an older chain)', () => {
		expect(parseArenaParamsEvent(paramsEvent({ version: V1 })).terms.mint_origin).toBeNull()
	})
})

describe('parseArenaParamsReadings — the list without the selection', () => {
	test('returns one reading per valid event and one named refusal per invalid one', () => {
		const good = paramsEvent({ version: V1, height: 200 })
		// A real event with its signature overwritten: the parse refuses it by name,
		// it is not silently dropped.
		const bad = { ...paramsEvent({ version: V2, height: 210 }), sig: '00'.repeat(64) }

		const { readings, refusals } = parseArenaParamsReadings([good, bad])

		expect(readings).toHaveLength(1)
		expect(readings[0].eventId).toBe(good.id)
		expect(refusals).toHaveLength(1)
		expect(refusals[0].eventId).toBe(bad.id)
		expect(refusals[0].refusal).toBe(ARENA_PARAMS_REFUSAL_BAD_SIGNATURE)
	})

	test('dedupes by event id, because two relays can only agree on an id', () => {
		const event = paramsEvent({ version: V1 })
		const { readings, refusals } = parseArenaParamsReadings([event, event])
		expect(readings).toHaveLength(1)
		expect(refusals).toHaveLength(0)
	})
})

// =========================================================================
// 6. Where "held" is persisted
//
// The held generation lives in the SAME app-settings document as the pin, as
// `arenaParamsHeldVersion` — the app's own record of the generation it last
// verified by lineage, beside the operator's manual brake. The settings document
// is published as the instance's kind-31990 and resolved server-side
// (`/api/config`), so the field travels the same route as `arenaParamsVersion`.
// =========================================================================

const BASE_SETTINGS = {
	name: 'instance',
	displayName: 'Instance',
	picture: '/images/logo.svg',
	banner: '/images/banner.svg',
	ownerPk: hex('f'),
	allowRegister: false,
	defaultCurrency: 'sat',
}

describe('where the held generation is persisted', () => {
	test('AppSettings carries arenaParamsHeldVersion beside the pin', () => {
		const parsed = AppSettingsSchema.parse({
			...BASE_SETTINGS,
			arenaParamsVersion: V0,
			arenaParamsHeldVersion: V1,
		})
		expect(parsed.arenaParamsVersion).toBe(V0)
		expect(parsed.arenaParamsHeldVersion).toBe(V1)
	})

	test('a malformed held version is refused, as a malformed pin is', () => {
		expect(AppSettingsSchema.safeParse({ ...BASE_SETTINGS, arenaParamsHeldVersion: 'not-a-digest' }).success).toBe(false)
	})
})