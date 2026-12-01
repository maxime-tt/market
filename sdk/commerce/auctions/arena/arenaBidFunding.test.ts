/**
 * `sdk/commerce/auctions/arena/arenaBidFunding.test.ts` — the consolidated
 * protocol's bid funding payload.
 *
 * Every assertion here is against a **real** primitive, not a re-implementation
 * of one:
 *
 * - the lock secrets are produced by the pinned `cashu-ts` 5.0.0-rc.4 output
 *   builder, so "five tags in canonical order" is the wallet's actual output;
 * - the digest is checked against the reference chain's own golden vector
 *   (`chain/sigall.go` `sigAllGoldenDigest`), so client and validator are proven
 *   to agree on layout B before any bid exists;
 * - the template signatures are real BIP-340 signatures over the recomputed
 *   digest and are verified with the same key.
 *
 * The fixture `C` values are opaque 33-byte strings: nothing in this slice
 * verifies DLEQ (that is the mint's and the chain's job), and the templates
 * bind inputs by their committed secret exactly as consensus does.
 */
import { describe, expect, test } from 'bun:test'
import { OutputData, schnorrSignDigest } from '@cashu/cashu-ts'
import {
	ARENA_SIGALL_GOLDEN_DIGEST,
	ArenaBidFundingError,
	arenaBidLocktimeFloor,
	arenaDenominationSplit,
	arenaKeysetDenominations,
	arenaOutputBPoint,
	arenaSigAllDigest,
	arenaSettleDestinations,
	arenaWalletPubkey,
	buildArenaBidFunding,
	buildArenaEscrowLockOptions,
	buildArenaOutcomeTemplate,
	parseArenaEscrowLock,
	validateArenaEscrowLock,
	verifyArenaBidFunding,
	type ArenaBidFunding,
	type ArenaEscrowProof,
	type ArenaOutcomeTemplate,
	type ArenaWalletSpendSigner,
} from './arenaBidFunding'
import { auctionFormToCreateInput, getArenaCreateIssues, validateArenaCreateInput } from '@sdk/commerce/auctions/auctionPublishValidation'
import type { AuctionFormData } from '@sdk/commerce/auctions/auctionForm'

// ---------- Fixtures -------------------------------------------------------

const BIDDER_SK = '11'.repeat(32)
const COMMITTEE_SK = '22'.repeat(32)
const SELLER_SK = '33'.repeat(32)
const V4V_SK = '44'.repeat(32)
const BIDDER = arenaWalletPubkey(BIDDER_SK)
const COMMITTEE = arenaWalletPubkey(COMMITTEE_SK)
const SELLER = arenaWalletPubkey(SELLER_SK)
const V4V = arenaWalletPubkey(V4V_SK)
const KEYSET = '009a1f293253e41e'
/** The pinned keyset's keys: the standard power-of-two denominations, 1 … 2048. */
const KEYSET_KEYS = Object.fromEntries(Array.from({ length: 12 }, (_, bit) => [String(1 << bit), `02${'0'.repeat(64)}`]))
/** A deliberately nonstandard keyset: 1, 5 and 25 only. */
const ODD_KEYS = { '1': `02${'1'.repeat(64)}`, '5': `02${'2'.repeat(64)}`, '25': `02${'3'.repeat(64)}` }
const LOCKTIME = 1_800_000_000
const FIXTURE_C = `02${'ab'.repeat(32)}`

const walletSigner: ArenaWalletSpendSigner = {
	pubkey: BIDDER,
	signDigest: (digest) => schnorrSignDigest(digest, BIDDER_SK),
}

/** Powers of two, in the order a mint's denomination split produces. */
const denominations = (amount: number): number[] => {
	const out: number[] = []
	for (let bit = 1 << 30; bit >= 1; bit >>= 1) if (amount & bit) out.push(bit)
	return out
}

/**
 * The proofs a Coco `p2pk` send of `amount` produces: one output per
 * denomination, each with the same canonical tags and its own nonce.
 */
function escrowProofs(
	amount: number,
	over: Partial<{ bidderWallet: string; committeeKey: string; locktime: number; keysetId: string }> = {},
): ArenaEscrowProof[] {
	const options = buildArenaEscrowLockOptions({
		bidderWallet: over.bidderWallet ?? BIDDER,
		committeeKey: over.committeeKey ?? COMMITTEE,
		locktime: over.locktime ?? LOCKTIME,
	})
	return denominations(amount).map((denomination) => {
		const output = OutputData.createSingleP2PKData(options, denomination, over.keysetId ?? KEYSET)
		return {
			id: over.keysetId ?? KEYSET,
			amount: denomination,
			secret: new TextDecoder().decode(output.secret),
			C: FIXTURE_C,
		}
	})
}

const terms = (over: Partial<Parameters<typeof verifyArenaBidFunding>[1]> = {}) => ({
	bidderWallet: BIDDER,
	sellerWallet: SELLER,
	committeeKey: COMMITTEE,
	keysetId: KEYSET,
	keys: KEYSET_KEYS,
	minLocktime: LOCKTIME,
	...over,
})

/** A canonical secret, for the refusal tests: every field is chosen by the test. */
const secretWith = (body: { nonce?: string; data?: string; tags: string[][] }): string =>
	JSON.stringify(['P2PK', { nonce: body.nonce ?? 'ab'.repeat(32), data: body.data ?? BIDDER, tags: body.tags }])

const canonicalTags = (over: Partial<Record<'locktime' | 'pubkeys' | 'n_sigs' | 'refund' | 'sigflag', string>> = {}) => [
	['locktime', over.locktime ?? String(LOCKTIME)],
	['pubkeys', over.pubkeys ?? COMMITTEE],
	['n_sigs', over.n_sigs ?? '2'],
	['refund', over.refund ?? BIDDER],
	['sigflag', over.sigflag ?? 'SIG_ALL'],
]

const refusalOf = (fn: () => unknown): string => {
	try {
		fn()
	} catch (error) {
		if (error instanceof ArenaBidFundingError) return error.refusal
		throw error
	}
	throw new Error('expected a refusal, got a result')
}

// ---------- The lock -------------------------------------------------------

describe('the escrow lock — exactly five tags, canonical order', () => {
	test('cashu-ts emits the accepted five-tag 2-of-2 SIG_ALL secret', () => {
		const options = buildArenaEscrowLockOptions({ bidderWallet: BIDDER, committeeKey: COMMITTEE, locktime: LOCKTIME })
		const secret = new TextDecoder().decode(OutputData.createSingleP2PKData(options, 64, KEYSET).secret)
		const parsed = JSON.parse(secret)
		expect(parsed[0]).toBe('P2PK')
		expect(parsed[1].nonce).toMatch(/^[0-9a-f]{64}$/)
		expect(parsed[1].data).toBe(BIDDER)
		expect(parsed[1].tags.map((tag: string[]) => tag[0])).toEqual(['locktime', 'pubkeys', 'n_sigs', 'refund', 'sigflag'])
		expect(parsed[1].tags).toHaveLength(5)
		expect(parsed[1].tags[0]).toEqual(['locktime', String(LOCKTIME)])
		expect(parsed[1].tags[1]).toEqual(['pubkeys', COMMITTEE])
		expect(parsed[1].tags[2]).toEqual(['n_sigs', '2'])
		expect(parsed[1].tags[3]).toEqual(['refund', BIDDER])
		expect(parsed[1].tags[4]).toEqual(['sigflag', 'SIG_ALL'])
	})

	test('the parser accepts it and returns its locktime and nonce', () => {
		const proof = escrowProofs(64)[0]
		const parsed = parseArenaEscrowLock(proof.secret, { bidderWallet: BIDDER, committeeKey: COMMITTEE, minLocktime: LOCKTIME })
		expect(parsed.locktime).toBe(LOCKTIME)
		expect(parsed.nonce).toMatch(/^[0-9a-f]{64}$/)
		expect(() =>
			validateArenaEscrowLock(escrowProofs(1000), { bidderWallet: BIDDER, committeeKey: COMMITTEE, minLocktime: LOCKTIME }),
		).not.toThrow()
	})

	const cases: { name: string; secret: string; minLocktime?: number; refusal: string }[] = [
		{
			name: 'a one-of-one lock (no pubkeys, no n_sigs)',
			secret: secretWith({
				tags: [
					['locktime', String(LOCKTIME)],
					['sigflag', 'SIG_ALL'],
				],
			}),
			refusal: 'lock.tag-count',
		},
		{
			name: 'a lock with n_sigs of 1',
			secret: secretWith({ tags: canonicalTags({ n_sigs: '1' }) }),
			refusal: 'lock.n-sigs-not-2',
		},
		{
			name: 'a lock whose pubkeys are not the committee',
			secret: secretWith({ tags: canonicalTags({ pubkeys: SELLER }) }),
			refusal: 'lock.pubkeys-not-committee',
		},
		{
			name: 'a six-tag lock carrying n_sigs_refund',
			secret: secretWith({
				tags: [...canonicalTags(), ['n_sigs_refund', '2']],
			}),
			refusal: 'lock.tag-count',
		},
		{
			name: 'a readable nonce',
			secret: secretWith({ nonce: 'v1', tags: canonicalTags() }),
			refusal: 'lock.bad-nonce',
		},
		{
			name: 'an uppercase nonce',
			secret: secretWith({ nonce: 'AB'.repeat(32), tags: canonicalTags() }),
			refusal: 'lock.bad-nonce',
		},
		{
			name: 'a non-canonical (whitespace) secret',
			secret: JSON.stringify(['P2PK', { nonce: 'ab'.repeat(32), data: BIDDER, tags: canonicalTags() }], null, 1),
			refusal: 'lock.not-canonical',
		},
		{
			name: 'data that is not the bidder wallet key',
			secret: secretWith({ data: SELLER, tags: canonicalTags() }),
			refusal: 'lock.data-not-bidder',
		},
		{
			name: 'a refund branch that is not the bidder',
			secret: secretWith({ tags: canonicalTags({ refund: SELLER }) }),
			refusal: 'lock.refund-not-bidder',
		},
		{
			name: 'SIG_INPUTS instead of SIG_ALL',
			secret: secretWith({ tags: canonicalTags({ sigflag: 'SIG_INPUTS' }) }),
			refusal: 'lock.not-sig-all',
		},
		{
			name: 'a tag with two values',
			secret: secretWith({ tags: [['locktime', String(LOCKTIME), 'extra'], ...canonicalTags().slice(1)] }),
			refusal: 'lock.tag-shape',
		},
		{
			name: 'the wrong first tag',
			secret: secretWith({ tags: [canonicalTags()[1], canonicalTags()[0], ...canonicalTags().slice(2)] }),
			refusal: 'lock.first-tag-not-locktime',
		},
		{
			name: 'a non-decimal locktime',
			secret: secretWith({ tags: canonicalTags({ locktime: `${LOCKTIME}.0` }) }),
			refusal: 'lock.locktime-not-integer',
		},
		{
			name: 'a locktime below the floor',
			secret: secretWith({ tags: canonicalTags({ locktime: String(LOCKTIME - 1) }) }),
			refusal: 'lock.locktime-below-floor',
		},
	]

	for (const { name, secret, minLocktime, refusal } of cases) {
		test(`refuses ${name} by name (${refusal})`, () => {
			expect(
				refusalOf(() =>
					parseArenaEscrowLock(secret, { bidderWallet: BIDDER, committeeKey: COMMITTEE, minLocktime: minLocktime ?? LOCKTIME }),
				),
			).toBe(refusal)
		})
	}

	test('refuses proofs that do not share one identical lock', () => {
		const proofs = [...escrowProofs(64), ...escrowProofs(1, { locktime: LOCKTIME + 1 })]
		expect(refusalOf(() => validateArenaEscrowLock(proofs, { bidderWallet: BIDDER, committeeKey: COMMITTEE, minLocktime: LOCKTIME }))).toBe(
			'lock.proofs-share-no-lock',
		)
	})

	test('refuses an empty proof set', () => {
		expect(refusalOf(() => validateArenaEscrowLock([], { bidderWallet: BIDDER, committeeKey: COMMITTEE, minLocktime: LOCKTIME }))).toBe(
			'lock.no-proofs',
		)
	})
})

// ---------- The locktime floor ---------------------------------------------

describe('the locktime floor — the end THIS bid establishes', () => {
	test('a fixed lot uses its own EndAt plus safety and latency', () => {
		expect(arenaBidLocktimeFloor({ mode: 'fixed', endAt: 1000, windowSec: 300, now: 500 })).toBe(1000 + 900 + 15)
	})

	test('an anti-snipe bid with plenty of time left uses EndAt', () => {
		expect(arenaBidLocktimeFloor({ mode: 'antisnipe', endAt: 2000, windowSec: 300, now: 500 })).toBe(2000 + 900 + 15)
	})

	test('an anti-snipe bid inside the window uses the admitting block plus windowSec, not the old EndAt', () => {
		// 60 s left, a 300 s window: the bid resets the clock to 900, so the lock
		// must clear 900 + 915, not 700 + 915. Checking the old end is the exact
		// bug spec §2.2 records. The end is established against the block that
		// ADMITS the bid (`now + latency`, the chain's own client), not the
		// bidder's clock — locking a latency short is refused by the chain.
		expect(arenaBidLocktimeFloor({ mode: 'antisnipe', endAt: 760, windowSec: 300, now: 700 })).toBe(700 + 15 + 300 + 900 + 15)
		expect(arenaBidLocktimeFloor({ mode: 'antisnipe', endAt: 760, windowSec: 300, now: 700 })).toBeGreaterThan(760 + 900 + 15)
	})

	test('the safety and latency are parameters, not assumptions', () => {
		expect(arenaBidLocktimeFloor({ mode: 'fixed', endAt: 1000, now: 1, settlementSafetySec: 10, bidToConsensusLatencySec: 2 })).toBe(1012)
	})
})

// ---------- The templates --------------------------------------------------

describe('the outcome templates', () => {
	test('the layout-B digest matches the reference chain golden vector', () => {
		expect(
			arenaSigAllDigest(
				[
					{ secret: 'sigall-golden-secret-0001', C: '02cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' },
					{ secret: 'sigall-golden-secret-0002', C: '03dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' },
				],
				[
					{ amount: 1, B_: '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
					{ amount: 2, B_: '03bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
				],
			),
		).toBe(ARENA_SIGALL_GOLDEN_DIGEST)
	})

	test('B_ recomputes from the committed secret and opening', () => {
		const output = OutputData.createSingleP2PKData({ kind: 'P2PK', data: SELLER }, 64, KEYSET)
		const r = output.blindingFactor.toString(16).padStart(64, '0')
		expect(arenaOutputBPoint({ secret: new TextDecoder().decode(output.secret), r })).toBe(output.blindedMessage.B_)
	})

	test('settle pays the seller, refund pays the bidder, both sum to the bid', async () => {
		const proofs = escrowProofs(1000)
		const funding = await buildArenaBidFunding({
			proofs,
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		expect(funding.proofs.reduce((sum, proof) => sum + proof.amount, 0)).toBe(1000)
		expect(funding.outcome_templates.settle.outputs.reduce((sum, output) => sum + output.amount, 0)).toBe(1000)
		expect(funding.outcome_templates.refund.outputs.reduce((sum, output) => sum + output.amount, 0)).toBe(1000)
		expect(JSON.parse(funding.outcome_templates.settle.outputs[0].secret)[1].data).toBe(SELLER)
		expect(JSON.parse(funding.outcome_templates.refund.outputs[0].secret)[1].data).toBe(BIDDER)
		expect(funding.locktime).toBe(LOCKTIME)
		expect(() => verifyArenaBidFunding(funding, terms())).not.toThrow()
	})

	test('the v4v split is paid in order, with the seller remainder last', () => {
		expect(
			arenaSettleDestinations({
				amount: 1000,
				sellerWallet: SELLER,
				v4vSplit: [{ role: 'validator', recipientPubkey: V4V, allocationBps: 500 }],
			}),
		).toEqual([
			{ recipient: V4V, amount: 50 },
			{ recipient: SELLER, amount: 950 },
		])
	})

	test('a split that rounds a row to zero drops that leg and leaves the sats with the seller', () => {
		expect(
			arenaSettleDestinations({
				amount: 100,
				sellerWallet: SELLER,
				v4vSplit: [{ role: 'validator', recipientPubkey: V4V, allocationBps: 1 }],
			}),
		).toEqual([{ recipient: SELLER, amount: 100 }])
	})

	test('the dust floor is ceil(ppk / 1000) + 1: at ppk 0 a 1-sat leg is paid, a 0-sat leg is not', () => {
		const hundredBps = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 100 }]
		// ppk 0 → floor 1: a 1-sat share (1% of 100) is paid; a 0-sat share (1% of 9) is not.
		expect(arenaSettleDestinations({ amount: 100, sellerWallet: SELLER, v4vSplit: hundredBps, inputFeePpk: 0 })).toEqual([
			{ recipient: V4V, amount: 1 },
			{ recipient: SELLER, amount: 99 },
		])
		expect(arenaSettleDestinations({ amount: 9, sellerWallet: SELLER, v4vSplit: hundredBps, inputFeePpk: 0 })).toEqual([
			{ recipient: SELLER, amount: 9 },
		])
	})

	test('at ppk 100 and 1000 the floor is 2: a 1-sat leg is dropped and a 2-sat leg is paid', () => {
		const hundredBps = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 100 }]
		for (const inputFeePpk of [100, 1000]) {
			// 1% of 100 is 1 sat — below the floor 2, so dropped; the seller keeps all 100.
			expect(arenaSettleDestinations({ amount: 100, sellerWallet: SELLER, v4vSplit: hundredBps, inputFeePpk })).toEqual([
				{ recipient: SELLER, amount: 100 },
			])
			// 1% of 200 is 2 sats — exactly the floor, so paid; the seller keeps 198.
			expect(arenaSettleDestinations({ amount: 200, sellerWallet: SELLER, v4vSplit: hundredBps, inputFeePpk })).toEqual([
				{ recipient: V4V, amount: 2 },
				{ recipient: SELLER, amount: 198 },
			])
		}
	})

	test('the destinations always sum exactly to the bid, at every floor', () => {
		const other = arenaWalletPubkey('55'.repeat(32))
		const split = [
			{ role: 'validator', recipientPubkey: V4V, allocationBps: 500 },
			{ role: 'v4v', recipientPubkey: other, allocationBps: 100 },
		]
		for (const inputFeePpk of [0, 100, 1000]) {
			for (const amount of [10, 19, 20, 37, 1000]) {
				const destinations = arenaSettleDestinations({ amount, sellerWallet: SELLER, v4vSplit: split, inputFeePpk })
				expect(destinations.reduce((sum, destination) => sum + destination.amount, 0)).toBe(amount)
			}
		}
	})

	test('the destinations are a pure function of (split, amount, ppk)', () => {
		const split = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 2500 }]
		const args = { amount: 100, sellerWallet: SELLER, v4vSplit: split, inputFeePpk: 100 }
		expect(arenaSettleDestinations(args)).toEqual(arenaSettleDestinations(args))
		// 2500 bps of 100 = 25 sats, far above the floor 2, so nothing is dropped.
		expect(arenaSettleDestinations(args)).toEqual([
			{ recipient: V4V, amount: 25 },
			{ recipient: SELLER, amount: 75 },
		])
	})

	test('a split that allocates more than the bid is still refused by name', () => {
		expect(
			refusalOf(() =>
				arenaSettleDestinations({
					amount: 100,
					sellerWallet: SELLER,
					v4vSplit: [{ role: 'validator', recipientPubkey: V4V, allocationBps: 20_000 }],
				}),
			),
		).toBe('template.split-unrepresentable')
	})

	test('a settle template matches the committed split exactly', async () => {
		const split = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 500 }]
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})
		// The committed split's recipients are unchanged — one destination per
		// recipient — but each destination's amount is decomposed into the mint's
		// single-denomination outputs, in the chain's ASCENDING order within a
		// recipient: the v4v row (50 sats) is 2+16+32, and the seller's remainder
		// (950 sats) is 2+4+16+32+128+256+512.
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: JSON.parse(output.secret)[1].data as string,
			amount: output.amount,
		}))
		expect(payouts).toEqual([
			{ recipient: V4V, amount: 2 },
			{ recipient: V4V, amount: 16 },
			{ recipient: V4V, amount: 32 },
			{ recipient: SELLER, amount: 2 },
			{ recipient: SELLER, amount: 4 },
			{ recipient: SELLER, amount: 16 },
			{ recipient: SELLER, amount: 32 },
			{ recipient: SELLER, amount: 128 },
			{ recipient: SELLER, amount: 256 },
			{ recipient: SELLER, amount: 512 },
		])
		expect(funding.outcome_templates.settle.outputs.reduce((sum, output) => sum + output.amount, 0)).toBe(1000)
		expect(() => verifyArenaBidFunding(funding, terms({ v4vSplit: split }))).not.toThrow()
	})

	test('the settle template emits the chain’s literal order: committed rows, each ascending, seller last', async () => {
		// A literal, chain-derived expectation — NOT the producer's output read back.
		// The verifier mirrors the producer (`verifyArenaBidFunding` recomputes the
		// expected list with the same `arenaDenominationSplit`), so only a literal
		// transcribed from the chain's rule can catch a joint drift: `chain/v4v.go`
		// `splitSats` emits each committed row in committed order, each row's share
		// decomposed into the pinned denominations **ascending** (`chain/settle.go`
		// `splitAmount` sorts a destination's parts ascending), with the seller
		// remainder last, and `settleMatchesSplit` compares index-strict.
		//
		// Keyset: 1, 2, 4, …, 2048 (KEYSET_KEYS). Bid 1000 sats, rows 200 bps then
		// 300 bps, so the seller keeps 950:
		//   200 bps → 20 sats  = 4 + 16
		//   300 bps → 30 sats  = 2 + 4 + 8 + 16
		//   seller  → 950 sats = 2 + 4 + 16 + 32 + 128 + 256 + 512
		const other = arenaWalletPubkey('55'.repeat(32))
		const split = [
			{ role: 'validator', recipientPubkey: V4V, allocationBps: 200 },
			{ role: 'v4v', recipientPubkey: other, allocationBps: 300 },
		]
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: (JSON.parse(output.secret) as [string, { data: string }])[1].data,
			amount: output.amount,
		}))
		expect(payouts).toEqual([
			{ recipient: V4V, amount: 4 },
			{ recipient: V4V, amount: 16 },
			{ recipient: other, amount: 2 },
			{ recipient: other, amount: 4 },
			{ recipient: other, amount: 8 },
			{ recipient: other, amount: 16 },
			{ recipient: SELLER, amount: 2 },
			{ recipient: SELLER, amount: 4 },
			{ recipient: SELLER, amount: 16 },
			{ recipient: SELLER, amount: 32 },
			{ recipient: SELLER, amount: 128 },
			{ recipient: SELLER, amount: 256 },
			{ recipient: SELLER, amount: 512 },
		])
		expect(payouts.reduce((sum, payout) => sum + payout.amount, 0)).toBe(1000)
		// The corrected template is exactly what the verifier accepts.
		expect(verifyArenaBidFunding(funding, terms({ v4vSplit: split }))).toBe(LOCKTIME)
	})

	test('no destination’s parts are descending, and each recipient leads with its smallest denomination', async () => {
		const other = arenaWalletPubkey('55'.repeat(32))
		const split = [
			{ role: 'validator', recipientPubkey: V4V, allocationBps: 200 },
			{ role: 'v4v', recipientPubkey: other, allocationBps: 300 },
		]
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: (JSON.parse(output.secret) as [string, { data: string }])[1].data,
			amount: output.amount,
		}))
		const partsByRecipient = new Map<string, number[]>()
		for (const payout of payouts) {
			const parts = partsByRecipient.get(payout.recipient) ?? []
			parts.push(payout.amount)
			partsByRecipient.set(payout.recipient, parts)
		}
		// Committed rows in committed order, the seller remainder last: one
		// contiguous run per recipient, never interleaved.
		expect([...partsByRecipient.keys()]).toEqual([V4V, other, SELLER])
		for (const parts of partsByRecipient.values()) {
			for (let index = 1; index < parts.length; index += 1) {
				expect(parts[index]).toBeGreaterThanOrEqual(parts[index - 1])
			}
			expect(parts[0]).toBe(Math.min(...parts))
		}
	})

	test('a fee-bearing keyset drops the sub-floor leg in the built template, and the payload still verifies', async () => {
		const split = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 100 }] // 1% → 1 sat of 100
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(100),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
			inputFeePpk: 100, // floor 2 → the 1-sat leg is dust
		})
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: JSON.parse(output.secret)[1].data as string,
			amount: output.amount,
		}))
		// 100 = 4 + 32 + 64, all to the seller (ascending, the chain's order): the
		// v4v row produced no output at all.
		expect(payouts).toEqual([
			{ recipient: SELLER, amount: 4 },
			{ recipient: SELLER, amount: 32 },
			{ recipient: SELLER, amount: 64 },
		])
		expect(() => verifyArenaBidFunding(funding, terms({ v4vSplit: split, inputFeePpk: 100 }))).not.toThrow()
		// The observed fee is part of the commitment: a verifier that assumes no
		// fee expects the 1-sat leg and disagrees.
		expect(refusalOf(() => verifyArenaBidFunding(funding, terms({ v4vSplit: split })))).toBe('template.split-omits')
	})

	test('a refund template that pays a split recipient is refused', async () => {
		const split = [{ role: 'validator', recipientPubkey: V4V, allocationBps: 500 }]
		const proofs = escrowProofs(1000)
		const refund = await buildArenaOutcomeTemplate({
			proofs,
			destinations: [{ recipient: V4V, amount: 1000 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const funding = (await buildArenaBidFunding({
			proofs,
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})) as ArenaBidFunding
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, refund } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms({ v4vSplit: split })))).toBe('template.refund-pays-split')
	})

	test('a bidder who is also a committed split recipient still refunds to itself', async () => {
		// A seller may name a patron who also bids on the lot. The refund pays the bidder, which
		// happens to be a split recipient: that is still a refund, not a split payout, so the
		// payload must verify rather than be refused as `template.refund-pays-split`.
		const split = [{ role: 'v4v', recipientPubkey: BIDDER, allocationBps: 500 }]
		const funding = (await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})) as ArenaBidFunding
		expect(() => verifyArenaBidFunding(funding, terms({ v4vSplit: split }))).not.toThrow()
	})

	test('an output that re-locks the escrow to the committee key is refused', async () => {
		const proofs = escrowProofs(1000)
		const settle = await buildArenaOutcomeTemplate({
			proofs,
			destinations: [{ recipient: COMMITTEE, amount: 1000 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const funding = await buildArenaBidFunding({
			proofs,
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.escrow-relock')
	})

	test('a template for the wrong destination is refused', async () => {
		const proofs = escrowProofs(1000)
		const settle = await buildArenaOutcomeTemplate({
			proofs,
			destinations: [{ recipient: V4V, amount: 1000 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const funding = await buildArenaBidFunding({
			proofs,
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.destination')
	})

	test('a changed digest is refused', async () => {
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const settle: ArenaOutcomeTemplate = { ...funding.outcome_templates.settle, digest: 'ab'.repeat(32) }
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.digest')
	})

	test('a template not signed by the bidder is refused', async () => {
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const wrongSigner: ArenaWalletSpendSigner = {
			pubkey: BIDDER,
			signDigest: (digest) => schnorrSignDigest(digest, SELLER_SK),
		}
		const settle = await buildArenaOutcomeTemplate({
			proofs: funding.proofs,
			destinations: [{ recipient: SELLER, amount: 1000 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: wrongSigner,
		})
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.not-signed-by-bidder')
	})

	test('a template whose inputs are not the committed proofs is refused', async () => {
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const otherProofs = escrowProofs(1000)
		const settle = await buildArenaOutcomeTemplate({
			proofs: otherProofs,
			destinations: [{ recipient: SELLER, amount: 1000 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.inputs-not-committed-proofs')
	})
})

// ---------- The payout is decomposed into the mint's denominations ----------

describe('a payout is decomposed into the mint keyset’s denominations', () => {
	test('a 100-sat destination becomes 4 + 32 + 64, and an 80-sat destination 16 + 64', async () => {
		const decomposeDestination = (amount: number) =>
			buildArenaOutcomeTemplate({
				proofs: escrowProofs(amount),
				destinations: [{ recipient: SELLER, amount }],
				keysetId: KEYSET,
				keys: KEYSET_KEYS,
				signer: walletSigner,
			})
		expect((await decomposeDestination(100)).outputs.map((output) => output.amount)).toEqual([4, 32, 64])
		expect((await decomposeDestination(80)).outputs.map((output) => output.amount)).toEqual([16, 64])
	})

	test('the decomposed outputs still reconcile with the locked inputs', async () => {
		const proofs = escrowProofs(100)
		const template = await buildArenaOutcomeTemplate({
			proofs,
			destinations: [{ recipient: SELLER, amount: 100 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const locked = proofs.reduce((sum, proof) => sum + proof.amount, 0)
		expect(template.inputs.reduce((sum, proof) => sum + proof.amount, 0)).toBe(locked)
		expect(template.outputs.reduce((sum, output) => sum + output.amount, 0)).toBe(locked)
		// And every output is a denomination the keyset actually has.
		const denominations = new Set(arenaKeysetDenominations(KEYSET_KEYS))
		for (const output of template.outputs) expect(denominations.has(output.amount)).toBe(true)
	})

	test('a v4v split keeps exactly one destination per recipient, and decomposes each', async () => {
		const other = arenaWalletPubkey('55'.repeat(32))
		const split = [
			{ role: 'validator', recipientPubkey: V4V, allocationBps: 2500 },
			{ role: 'v4v', recipientPubkey: other, allocationBps: 2500 },
		]
		// Still one destination per recipient: the two split rows, then the seller remainder.
		expect(arenaSettleDestinations({ amount: 100, sellerWallet: SELLER, v4vSplit: split })).toEqual([
			{ recipient: V4V, amount: 25 },
			{ recipient: other, amount: 25 },
			{ recipient: SELLER, amount: 50 },
		])
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(100),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: split,
		})
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: JSON.parse(output.secret)[1].data as string,
			amount: output.amount,
		}))
		// 25 = 1+8+16 for each split row, 50 = 2+16+32 for the seller remainder,
		// each recipient's parts ascending as the chain lays them out.
		expect(payouts).toEqual([
			{ recipient: V4V, amount: 1 },
			{ recipient: V4V, amount: 8 },
			{ recipient: V4V, amount: 16 },
			{ recipient: other, amount: 1 },
			{ recipient: other, amount: 8 },
			{ recipient: other, amount: 16 },
			{ recipient: SELLER, amount: 2 },
			{ recipient: SELLER, amount: 16 },
			{ recipient: SELLER, amount: 32 },
		])
		expect(() => verifyArenaBidFunding(funding, terms({ v4vSplit: split }))).not.toThrow()
	})

	test('the split follows the injected keyset, not a hardcoded power-of-two list', async () => {
		expect(arenaDenominationSplit(100, ODD_KEYS)).toEqual([25, 25, 25, 25])
		expect(arenaDenominationSplit(80, ODD_KEYS)).toEqual([5, 25, 25, 25])
		const template = await buildArenaOutcomeTemplate({
			proofs: escrowProofs(80),
			destinations: [{ recipient: SELLER, amount: 80 }],
			keysetId: KEYSET,
			keys: ODD_KEYS,
			signer: walletSigner,
		})
		expect(template.outputs.map((output) => output.amount)).toEqual([5, 25, 25, 25])
		expect(template.outputs.reduce((sum, output) => sum + output.amount, 0)).toBe(80)
	})

	test('an amount the keyset cannot make is refused, and no template is produced', async () => {
		// A keyset with no 1-sat key: 3 sats cannot be made from 5 and 25.
		const noOnes = { '5': `02${'5'.repeat(64)}`, '25': `02${'6'.repeat(64)}` }
		expect(refusalOf(() => arenaDenominationSplit(3, noOnes))).toBe('template.amount-unrepresentable')
		await expect(
			buildArenaOutcomeTemplate({
				proofs: escrowProofs(3),
				destinations: [{ recipient: SELLER, amount: 3 }],
				keysetId: KEYSET,
				keys: noOnes,
				signer: walletSigner,
			}),
		).rejects.toBeInstanceOf(ArenaBidFundingError)
	})

	test('a zero, negative or non-integer amount is refused by name', () => {
		expect(refusalOf(() => arenaDenominationSplit(0, KEYSET_KEYS))).toBe('template.amount-unrepresentable')
		expect(refusalOf(() => arenaDenominationSplit(-4, KEYSET_KEYS))).toBe('template.amount-unrepresentable')
		expect(refusalOf(() => arenaDenominationSplit(1.5, KEYSET_KEYS))).toBe('template.amount-unrepresentable')
	})

	test('a keyset naming no usable denomination is refused by name', () => {
		expect(refusalOf(() => arenaDenominationSplit(10, {}))).toBe('template.keyset-unusable')
		expect(refusalOf(() => arenaDenominationSplit(10, { '0': KEYSET_KEYS['1'] }))).toBe('template.keyset-unusable')
	})

	test('a single-output settle template is refused against the pinned keyset', async () => {
		// A keyset under which 1,000 is a single denomination builds the shape that
		// can never settle; verifying it against the real power-of-two keyset must
		// fail, because the expected payout there is six outputs.
		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
		})
		const single = await buildArenaOutcomeTemplate({
			proofs: funding.proofs,
			destinations: [{ recipient: SELLER, amount: 1000 }],
			keysetId: KEYSET,
			keys: { '1000': KEYSET_KEYS['512'] },
			signer: walletSigner,
		})
		expect(single.outputs.map((output) => output.amount)).toEqual([1000])
		const tampered = { ...funding, outcome_templates: { ...funding.outcome_templates, settle: single } }
		expect(refusalOf(() => verifyArenaBidFunding(tampered, terms()))).toBe('template.amount')
	})
})

// ---------- A v4v row is a 64-hex Nostr key, locked as a Cashu "02" key -----

/**
 * The defect these tests pin: the form takes a v4v recipient as a 64-hex x-only
 * Nostr key (what a seller pastes), while a Cashu P2PK lock — and the arena
 * chain's create gate — require NIP-61's `"02"`-prefixed form. The form's paste
 * is normalised at the ONE commit boundary (`auctionFormToCreateInput` /
 * `buildArenaCreateDraft`); these drive a real 64-hex key from that boundary to
 * the committed template, and assert the lock is `"02"`+x and consensus accepts
 * it. A bare 64-hex committed row is itself a named refusal.
 */
describe('a v4v recipient pasted as a 64-hex x-only key', () => {
	/** V4V's point has odd Y; this is the 64-hex form the create form holds. */
	const xOnly = V4V.slice(2)
	/** The committed, NIP-61-lock form the create writes for that key. */
	const committedP2pk = `02${xOnly}`

	// The form holds the seller's 64-hex Nostr pubkey, exactly as it is pasted.
	const formData: AuctionFormData = {
		auctionId: 'lot-split',
		title: 'T',
		description: 'D',
		imageUrl: 'https://img.example/split.png',
		media: [],
		category: 'Art',
		name: 'N',
		startPrice: '1000',
		minIncrement: '100',
		mode: 'fixed',
		windowSec: '',
		durationSec: 3600,
		v4vSplit: [{ role: 'v4v', recipientPubkey: xOnly, allocationBps: '500' }],
	}

	test('flows the form boundary → arenaSettleDestinations → the P2PK lock, and settles', async () => {
		// The form's 64-hex paste becomes the committed 02+x key at the one boundary.
		const committedInput = auctionFormToCreateInput(formData)
		const rows = committedInput.v4vSplit ?? []
		expect(rows).toHaveLength(1)
		expect(rows[0].recipientPubkey).toBe(committedP2pk)
		expect(rows[0].recipientPubkey).toHaveLength(66)

		const committed = validateArenaCreateInput(committedInput, { sellerWallet: SELLER }).v4vSplit
		expect(committed).toEqual([{ role: 'v4v', recipientPubkey: committedP2pk, allocationBps: 500 }])

		expect(arenaSettleDestinations({ amount: 1000, sellerWallet: SELLER, v4vSplit: committed })).toEqual([
			{ recipient: committedP2pk, amount: 50 },
			{ recipient: SELLER, amount: 950 },
		])

		const funding = await buildArenaBidFunding({
			proofs: escrowProofs(1000),
			sellerWallet: SELLER,
			bidderWallet: BIDDER,
			committeeKey: COMMITTEE,
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			minLocktime: LOCKTIME,
			signer: walletSigner,
			v4vSplit: committed,
		})
		const payouts = funding.outcome_templates.settle.outputs.map((output) => ({
			recipient: (JSON.parse(output.secret) as [string, { data: string }])[1].data,
			amount: output.amount,
		}))
		expect(payouts).toEqual([
			{ recipient: committedP2pk, amount: 2 },
			{ recipient: committedP2pk, amount: 16 },
			{ recipient: committedP2pk, amount: 32 },
			{ recipient: SELLER, amount: 2 },
			{ recipient: SELLER, amount: 4 },
			{ recipient: SELLER, amount: 16 },
			{ recipient: SELLER, amount: 32 },
			{ recipient: SELLER, amount: 128 },
			{ recipient: SELLER, amount: 256 },
			{ recipient: SELLER, amount: 512 },
		])
		expect(verifyArenaBidFunding(funding, terms({ v4vSplit: committed }))).toBe(LOCKTIME)
	})

	test('an odd-Y point commits and locks under "02", never "03"', async () => {
		// The fixture's parity is asserted, not assumed.
		expect(V4V.startsWith('03')).toBe(true)
		// The commit boundary never consults parity: the same key commits as 02+x.
		const rows = auctionFormToCreateInput(formData).v4vSplit ?? []
		expect(rows[0].recipientPubkey).toBe(committedP2pk)

		const template = await buildArenaOutcomeTemplate({
			proofs: escrowProofs(64),
			destinations: [{ recipient: xOnly, amount: 64 }],
			keysetId: KEYSET,
			keys: KEYSET_KEYS,
			signer: walletSigner,
		})
		const data = (JSON.parse(template.outputs[0].secret) as [string, { data: string }])[1].data
		// The mint strips the parity bit and verifies x-only (BIP-340), so the lock
		// names the point as `"02"`; `"03"` would be a parity the mint ignores.
		expect(data).toBe(committedP2pk)
		expect(data.startsWith('03')).toBe(false)
	})

	test('a bare 64-hex committed row is refused at the create gate by name', () => {
		// The chain's create gate admits only the committed 02+x form, so a row
		// that skipped the form boundary (a bare x-only paste) is a named refusal.
		const issues = getArenaCreateIssues(
			{ ...auctionFormToCreateInput(formData), v4vSplit: [{ role: 'v4v', recipientPubkey: xOnly, allocationBps: '500' }] },
			{ sellerWallet: SELLER },
		)
		expect(issues.map((issue) => issue.refusal)).toContain('create.bad-split-recipient')
	})

	test('junk is still refused by name at the lock boundary', async () => {
		await expect(
			buildArenaOutcomeTemplate({
				proofs: escrowProofs(64),
				destinations: [{ recipient: 'not-a-key', amount: 64 }],
				keysetId: KEYSET,
				keys: KEYSET_KEYS,
				signer: walletSigner,
			}),
		).rejects.toBeInstanceOf(ArenaBidFundingError)
		await expect(
			buildArenaOutcomeTemplate({
				proofs: escrowProofs(64),
				destinations: [{ recipient: 'not-a-key', amount: 64 }],
				keysetId: KEYSET,
				keys: KEYSET_KEYS,
				signer: walletSigner,
			}),
		).rejects.toMatchObject({ refusal: 'template.destination' })
	})
})
