/**
 * `scripts/auctions/live-v4v-split.test.ts` — the live V4V split integration
 * proof: the one live walk that carries a **non-empty `v4vSplit`** from the real
 * create builder through a funded escrow to the settle template the bidder
 * pre-signs.
 *
 * ## Why this file exists
 *
 * Every other driver in `scripts/auctions/` passes `v4vSplit: []`, so no live
 * test has ever exercised a split. The unit suite covers the split's arithmetic
 * with fixture keys; this file is the wire proof, against the running chain,
 * relay and mint, with **real 64-hex x-only Nostr pubkeys** as recipients — the
 * form the editor collects and the form the app commits as `02`+x.
 *
 * ## The two key forms
 *
 * A split row's recipient is a **64-hex x-only Nostr pubkey** in the create form
 * and a **66-hex `02`-prefixed NIP-61 lock key** in the committed content: the
 * chain's create gate (`chain/v4v.go` `validateV4VSplit` -> `isCompressedPub`)
 * admits only the compressed form, and the mint strips the parity prefix and
 * verifies x-only (BIP-340). `buildArenaCreateDraft` normalises the form input to
 * the committed form, so this driver feeds it the form's 64-hex keys and reports
 * the exact `02`+x row it committed.
 *
 * ## What it proves
 *
 * 1. The real builder (`publishArenaCreate`) accepts the 64-hex form and the
 *    chain's committed state **admits** the kind-1440 carrying the split.
 * 2. A real escrow is locked at the test mint and a kind-1441 bid is assembled
 *    through `assembleArenaBidFunding`.
 * 3. The committed settle template pays each `v4v` row `floor(amount * bps /
 *    10000)` as its **own** P2PK-locked output set (one output per mint
 *    denomination, locked to the `02`-prefixed key), and the seller the
 *    remainder `10000 - sum` bps.
 *
 * The bid's **commitment** is recorded, not asserted: the SDK's settle template
 * orders each recipient's denominations descending while the chain's
 * `splitSats` orders them ascending and `settleMatchesSplit` is index-strict, so
 * the chain refuses the SDK's split bid at CheckTx (no state record, no 1450).
 * That is a defect in the SDK/chain contract, outside this file's scope; the
 * report names it and the evidence.
 *
 * ## Opt-in, and invisible to the ordinary suite
 *
 * `bun run test:unit` gathers `*.test.ts` under `contextvm sdk ui platform
 * styles` only. This file is under `scripts/`, so with `AUCTIONS_LIVE` unset the
 * unit suite is byte-identical to the tip it branched from. It is still
 * type-checked, and gated with `test.skipIf(!LIVE)`.
 *
 * ## Re-run
 *
 *     AUCTIONS_LIVE=1 bun test scripts/auctions/live-v4v-split.test.ts
 *
 * The chain gateway (`http://127.0.0.1:8090`), the relay
 * (`wss://relay.playday.it`) and the mint (`http://127.0.0.1:3338`, FakeWallet)
 * must already be running — this test starts nothing.
 *
 * ## Money safety
 *
 * Each escrow lock runs exactly once and is never retried, and a bid is
 * published only after its escrow is locked.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { SimplePool } from 'nostr-tools/pool'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '@noble/hashes/utils.js'
import { MintQuoteState, Wallet, schnorrSignDigest, type Proof } from '@cashu/cashu-ts'
import type { Event } from '@sdk/core/nostr-io'
import type { NostrEventLike } from '@sdk/core'
import { createEventReadContext, createMemoryEventStore, type EventReadContext } from '@sdk/core/event-store'
import { getArenaCreateIssues } from '@sdk/commerce/auctions/auctionPublishValidation'
import { arenaWalletPubkey, type ArenaWalletSpendSigner } from '@sdk/commerce/auctions/arena'
import type { ArenaParamsTerms } from '@sdk/commerce/auctions/arena'
import { arenaCreateRulesFromParams, buildArenaCreateDraft, publishArenaBid, publishArenaCreate } from '@sdk/commerce/auctions/arena'
import { assembleArenaBidFunding, type ArenaBidFundPorts } from '@sdk/commerce/auctions/arena'
import { decodeArenaEvent, projectArenaEvents } from '@sdk/commerce/auctions/arena'
import { findAuction, readArenaReceipts, toAuctionDetailModel, type ArenaReceiptEventLike } from '@sdk/commerce/auctions/arena'
import { readArenaParams } from '@platform/web/auctions/relay/arenaParamsRead'
import {
	checkProofsSpent,
	escrowManagerForSource,
	fetchChainState,
	nostrPublisher,
	nowSec,
	pollChainUntil,
	pollRelayForBidReceipts,
	sleep,
	trackedWallet,
	type ChainState,
	type RawRelayEvent,
} from './liveArenaHarness'

// =========================================================================
// Live configuration (opt-in)
// =========================================================================

const LIVE = process.env.AUCTIONS_LIVE === '1'

const RELAY = process.env.AUCTIONS_LIVE_RELAY ?? 'wss://relay.playday.it'
const CHAIN_STATE_URL = process.env.AUCTIONS_LIVE_CHAIN_STATE ?? 'http://127.0.0.1:8090/api/state'

const CREATE_COMMIT_DEADLINE_MS = 60_000
const BID_COMMIT_DEADLINE_MS = 90_000
const MINT_QUOTE_DEADLINE_MS = 30_000
const TEST_TIMEOUT_MS = 600_000

const DURATION_SEC = 120
const START_PRICE_SATS = 1000
const MIN_INCREMENT_SATS = 8
const BID_AMOUNT_SATS = 1000

/**
 * The two committed split rows. Both legs are 2–3 % of a 1000-sat bid (20 and
 * 30 sat), comfortably above the dust floor (`keysetDustFloor(0)` = 1 sat), so
 * the exact committed amounts are stable.
 */
const EVEN_BPS = 300
const ODD_BPS = 200

// =========================================================================
// Small local helpers
// =========================================================================

/** A real 64-hex x-only Nostr pubkey whose point has the requested parity. */
function xOnlyRecipientWithParity(parity: '02' | '03'): string {
	for (;;) {
		const compressed = arenaWalletPubkey(bytesToHex(generateSecretKey()))
		if (compressed.startsWith(parity)) return compressed.slice(2)
	}
}

const asRaw = (event: {
	id: string
	pubkey: string
	kind: number
	created_at: number
	tags: readonly string[][]
	content: string
	sig?: string
}): RawRelayEvent => ({
	id: event.id,
	pubkey: event.pubkey,
	kind: event.kind,
	created_at: event.created_at,
	tags: event.tags as string[][],
	content: event.content,
	sig: event.sig ?? '',
})

/** One raw relay event by id, or `null` when the relay did not serve it. */
async function fetchRawById(pool: SimplePool, id: string): Promise<RawRelayEvent | null> {
	const [raw] = await pool.querySync([RELAY], { ids: [id] }, { maxWait: 8000 })
	return raw === undefined ? null : asRaw(raw)
}

/** The chain's own record of a refusal for one event, or `null` while none is recorded. */
function refusalFor(state: ChainState, eventId: string) {
	return (state.rejections ?? []).find((rejection) => rejection.event === eventId) ?? null
}

// =========================================================================
// The live walk
// =========================================================================

describe('live v4v split (chain + mint + relay)', () => {
	test.skipIf(!LIVE)(
		'a real 64-hex x-only v4v recipient is admitted at create and paid by the settle template',
		async () => {
			const pool = new SimplePool()
			const report: Record<string, unknown> = { relay: RELAY, chainStateUrl: CHAIN_STATE_URL }
			try {
				// ---- 1. The escrow terms, read the app's own way, from the relay ----
				const store = createMemoryEventStore()
				const stream: EventReadContext<NostrEventLike>['stream'] = async function* () {
					const raw = await pool.querySync([RELAY], { kinds: [1448] }, { maxWait: 8000 })
					for (const event of raw) yield { type: 'event', event: event as unknown as NostrEventLike }
					yield { type: 'caught-up', info: { eose: [RELAY], pending: [], complete: true } }
				}
				const { params: read } = await readArenaParams({ context: createEventReadContext({ store, stream }), deadlineMs: 8000 })
				if (read === null) throw new Error(`no anchored arena.params.v1 reading arrived on ${RELAY}`)
				const terms: ArenaParamsTerms = read.terms
				if (typeof terms.mint_url !== 'string' || typeof terms.keyset_id !== 'string' || typeof terms.group_key !== 'string')
					throw new Error('the params reading is missing mint_url / keyset_id / group_key')
				const mintUrl = terms.mint_url
				const keysetId = terms.keyset_id
				const rules = arenaCreateRulesFromParams(terms)
				report.params = { eventId: read.eventId, height: read.height, mintUrl, keysetId, groupKey: terms.group_key }

				// ---- 2. Two REAL 64-hex x-only recipients: one even-Y, one odd-Y ----
				// The odd-Y key is the case a parity-aware conversion would get wrong: the
				// mint strips the prefix and verifies x-only (BIP-340), so it commits and locks
				// under `02` exactly as an even-Y key does.
				const evenRecipient = xOnlyRecipientWithParity('02')
				const oddRecipient = xOnlyRecipientWithParity('03')
				for (const [label, recipient] of [
					['even', evenRecipient],
					['odd', oddRecipient],
				] as const) {
					expect(recipient).toMatch(/^[0-9a-f]{64}$/)
					console.log(`[v4v] ${label}-Y x-only recipient: ${recipient} -> committed 02${recipient}`)
				}
				// The chain's canonical order is (role, recipient pubkey); the settle template
				// must reproduce it, so the rows are written in that order (the committed form
				// shares the `02` prefix, so ordering by the x-only key is the same ordering).
				const splitRows = [
					{ role: 'v4v' as const, recipientPubkey: evenRecipient, allocationBps: String(EVEN_BPS) },
					{ role: 'v4v' as const, recipientPubkey: oddRecipient, allocationBps: String(ODD_BPS) },
				].sort((a, b) => (a.recipientPubkey < b.recipientPubkey ? -1 : 1))
				report.recipients = {
					evenXOnly: evenRecipient,
					evenCommitted: `02${evenRecipient}`,
					oddXOnly: oddRecipient,
					oddCommitted: `02${oddRecipient}`,
					rows: splitRows.map((row) => ({ ...row, allocationBps: Number(row.allocationBps) })),
					sellerRemainderBps: 10_000 - EVEN_BPS - ODD_BPS,
				}

				// ---- 3. A create carrying the split, through the app's own builder ----
				const sellerSk = generateSecretKey()
				const sellerPubkey = getPublicKey(sellerSk)
				const sellerWalletPrivate = bytesToHex(generateSecretKey())
				const sellerWallet = arenaWalletPubkey(sellerWalletPrivate)
				const d = `wsl-v4v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
				const coordinate = `1440:${sellerPubkey}:${d}`

				const createForm = {
					auctionId: d,
					title: 'WS-E live v4v split lot',
					description: 'Published by scripts/auctions/live-v4v-split.test.ts.',
					imageUrl: 'https://picsum.photos/seed/wsl-v4v/200',
					category: 'Test',
					name: 'WS-E live v4v',
					startPrice: String(START_PRICE_SATS),
					minIncrement: String(MIN_INCREMENT_SATS),
					mode: 'fixed',
					windowSec: '',
					durationSec: String(DURATION_SEC),
					media: [],
					v4vSplit: splitRows,
				}
				// The committed rows: the canonical `02`+x lock key the chain's create gate
				// admits. The app's own pre-flight validates the committed form.
				const committedInputRows = splitRows.map((row) => ({ ...row, recipientPubkey: `02${row.recipientPubkey}` }))
				const createIssues = getArenaCreateIssues({ ...createForm, v4vSplit: committedInputRows }, { sellerWallet, rules })
				expect(createIssues).toEqual([])
				const committedRows = committedInputRows.map((row) => ({ ...row, allocationBps: Number(row.allocationBps) }))

				// The real builder commits each row as the canonical `02`+x lock key.
				const draft = buildArenaCreateDraft(createForm, { sellerPubkey, sellerWallet, mintUrl, relays: [RELAY] })
				expect(draft.content.v4vSplit).toEqual(committedRows)

				const createResult = await publishArenaCreate(createForm, {
					sellerPubkey,
					sellerWallet,
					mintUrl,
					signer: {
						pubkey: sellerPubkey,
						sign: async (template: { kind: number; created_at: number; tags: string[][]; content: string }) =>
							finalizeEvent(template, sellerSk) as unknown as Event,
					},
					publisher: nostrPublisher(pool, RELAY),
					relays: [RELAY],
					now: nowSec(),
				})
				expect(createResult.outcome).toBe('accepted')
				const createEventId = createResult.eventId
				report.create = { eventId: createEventId, coordinate, seller: sellerPubkey, sellerWallet, committedRows }
				// The wire carries the committed form verbatim.
				const createRaw = await fetchRawById(pool, createEventId)
				if (createRaw === null) throw new Error(`the relay did not serve back the create ${createEventId}`)
				const wireContent = JSON.parse(createRaw.content) as { v4vSplit?: { role: string; recipientPubkey: string; allocationBps: number }[] }
				expect(wireContent.v4vSplit).toEqual(committedRows)
				report.wireSplit = wireContent.v4vSplit

				// ---- 4. The chain's own verdict on the create ----
				// The chain is the authority: a relay publish alone is not commitment. Poll
				// for the coordinate OR a recorded refusal, and record which arrived.
				const createDeadline = Date.now() + CREATE_COMMIT_DEADLINE_MS
				let committedLot: Record<string, unknown> | null = null
				let chainRefusal: { height: number; reason: string } | null = null
				let lastState = await fetchChainState(CHAIN_STATE_URL)
				while (Date.now() < createDeadline) {
					lastState = await fetchChainState(CHAIN_STATE_URL)
					if (coordinate in lastState.auctions) {
						committedLot = lastState.auctions[coordinate]
						break
					}
					const refusal = refusalFor(lastState, createEventId)
					if (refusal !== null) {
						chainRefusal = { height: refusal.height, reason: refusal.reason }
						break
					}
					await sleep(1000)
				}
				report.chainCreate =
					committedLot === null
						? { committed: false, refusal: chainRefusal, height: lastState.height }
						: { committed: true, lot: committedLot, height: lastState.height }
				expect(
					committedLot,
					`the chain did not admit the create ${createEventId} carrying the v4v split: ` +
						`${chainRefusal?.reason ?? 'no reason recorded'} (chain height ${chainRefusal?.height ?? 'unknown'}).`,
				).not.toBeNull()
				const committedSplit = (committedLot as { v4vSplit: { role: string; recipientPubkey: string; allocationBps: number }[] }).v4vSplit
				expect(committedSplit).toEqual(committedRows)

				// ---- 5. The model the bid is assembled against, from the relay ----
				// The chain's ACCEPTANCE is a separate anchored fact (kind 1449, schema
				// `arena.createadmit.v1`, tagged `e` with the lot's root). The app's bid gate
				// refuses a listing the chain has not accepted, so the admission must be in
				// the projection the model is built from.
				let admitRaw: RawRelayEvent | null = null
				const admitDeadline = Date.now() + CREATE_COMMIT_DEADLINE_MS
				while (Date.now() < admitDeadline) {
					const found = await pool.querySync([RELAY], { kinds: [1449], '#e': [createEventId], limit: 5 }, { maxWait: 6000 })
					admitRaw = (found as unknown as RawRelayEvent[]).find((event) => String(event.content).includes('arena.createadmit.v1')) ?? null
					if (admitRaw !== null) break
					await sleep(1000)
				}
				if (admitRaw === null) throw new Error(`the chain published no create-admission (kind 1449) for ${createEventId}`)
				const decoded: Parameters<typeof projectArenaEvents>[0][number][] = []
				for (const raw of [createRaw, admitRaw]) {
					const result = decodeArenaEvent(raw as unknown as NostrEventLike, RELAY)
					if (!result.ok) throw new Error(`the read gate refused ${raw.id}: ${result.refusal.reason}`)
					decoded.push(result.event)
				}
				const createView = findAuction(projectArenaEvents(decoded), coordinate)
				if (createView === null) throw new Error(`the projection did not deliver ${coordinate}`)
				const model = toAuctionDetailModel(createView, { now: nowSec(), status: 'settled' })
				expect(model.v4vSplit).toEqual(committedRows)
				expect(model.sellerWallet).toBe(sellerWallet)
				report.createAdmission = { eventId: admitRaw.id, content: admitRaw.content }

				// ---- 6. A real escrow, locked once, and the settle template it commits ----
				const cashuWallet = new Wallet(mintUrl)
				await cashuWallet.loadMint()
				const walletPrivate = bytesToHex(generateSecretKey())
				const walletPub = arenaWalletPubkey(walletPrivate)
				const quote = await cashuWallet.createMintQuoteBolt11(BID_AMOUNT_SATS)
				let quoteState = quote.state
				const mintDeadline = Date.now() + MINT_QUOTE_DEADLINE_MS
				while (quoteState !== MintQuoteState.PAID && quoteState !== MintQuoteState.ISSUED) {
					if (Date.now() > mintDeadline)
						throw new Error(`the mint quote ${quote.quote} was not PAID/ISSUED within ${MINT_QUOTE_DEADLINE_MS} ms`)
					await sleep(300)
					quoteState = (await cashuWallet.checkMintQuoteBolt11(quote.quote)).state
				}
				const funded = await cashuWallet.mintProofsBolt11(BID_AMOUNT_SATS, quote)
				const source = trackedWallet(mintUrl, funded)
				const walletSigner: ArenaWalletSpendSigner = {
					pubkey: walletPub,
					signDigest: (digestHex: string) => schnorrSignDigest(digestHex, walletPrivate),
				}
				const ports: ArenaBidFundPorts = {
					readConfig: async () => ({
						committee_public_key: terms.group_key as string,
						mint_url: terms.mint_url,
						keyset_id: terms.keyset_id,
						keys: terms.keys,
						settlement_safety_sec: terms.settlement_safety_sec,
						bid_to_consensus_latency_sec: terms.bid_to_consensus_latency_sec,
						min_window_sec: terms.min_window_sec,
						max_window_sec: terms.max_window_sec,
						min_duration_sec: terms.min_duration_sec,
						max_duration_sec: terms.max_duration_sec,
						max_proofs: terms.max_proofs,
						threshold: terms.threshold,
					}),
					readWalletSigner: () => walletSigner,
					readEscrowManager: () => escrowManagerForSource(cashuWallet, source, mintUrl),
				}
				const { funding, fundingTerms } = await assembleArenaBidFunding({ model, amount: BID_AMOUNT_SATS, now: nowSec() }, ports)
				expect(fundingTerms.v4vSplit).toEqual(committedRows)

				// The settle template's outputs, decoded: recipient + amount, one per mint
				// denomination, each locked to its own `02` P2PK key.
				const settleOutputs = funding.outcome_templates.settle.outputs.map((output) => {
					const parsed = JSON.parse(output.secret) as [string, { data: string }]
					return { recipient: parsed[1].data, amount: output.amount }
				})
				const evenPayout = settleOutputs.filter((output) => output.recipient === `02${evenRecipient}`).reduce((sum, o) => sum + o.amount, 0)
				const oddPayout = settleOutputs.filter((output) => output.recipient === `02${oddRecipient}`).reduce((sum, o) => sum + o.amount, 0)
				const sellerPayout = settleOutputs.filter((output) => output.recipient === sellerWallet).reduce((sum, o) => sum + o.amount, 0)
				expect(evenPayout).toBe(Math.floor((BID_AMOUNT_SATS * EVEN_BPS) / 10_000))
				expect(oddPayout).toBe(Math.floor((BID_AMOUNT_SATS * ODD_BPS) / 10_000))
				expect(sellerPayout).toBe(BID_AMOUNT_SATS - evenPayout - oddPayout)
				expect(evenPayout + oddPayout + sellerPayout).toBe(BID_AMOUNT_SATS)
				// The odd-Y recipient is locked under `02`, never `03`: the mint strips parity
				// and verifies x-only (BIP-340), so `02` is the only correct lock form.
				expect(settleOutputs.some((output) => output.recipient === `03${oddRecipient}`)).toBe(false)
				report.escrow = { locktime: funding.locktime, proofs: funding.proofs.length, wallet: walletPub, quoteId: quote.quote }
				report.settleTemplate = {
					bidAmount: BID_AMOUNT_SATS,
					evenRecipient: `02${evenRecipient}`,
					evenPayout,
					oddRecipient: `02${oddRecipient}`,
					oddPayout,
					sellerWallet,
					sellerPayout,
					outputs: settleOutputs,
					note: 'one output per mint denomination; per recipient ascending; recipients in committed-row order with the seller last',
				}

				// The template order the chain demands: per recipient the denominations
				// ASCENDING, recipients in committed-row order, the seller remainder last.
				// `chain/v4v.go` `settleMatchesSplit` compares the template to `splitSats`' own
				// decomposition index-by-index, so any other order is refused at bid admission.
				// This is the regression that would have caught the descending-order defect.
				const settleGroups: { recipient: string; amounts: number[] }[] = []
				for (const output of settleOutputs) {
					const last = settleGroups.at(-1)
					if (last !== undefined && last.recipient === output.recipient) last.amounts.push(output.amount)
					else settleGroups.push({ recipient: output.recipient, amounts: [output.amount] })
				}
				const committedRecipients = (model.v4vSplit ?? []).map((row) => row.recipientPubkey.toLowerCase())
				const floors = (model.v4vSplit ?? []).map((row) => Math.floor((BID_AMOUNT_SATS * row.allocationBps) / 10_000))
				const keysetKeys = terms.keys ?? {}
				expect(settleGroups.map((group) => group.recipient)).toEqual([...committedRecipients, sellerWallet])
				// Ascending, strictly: 2 < 4 < 8 < 16, never 16,8,4,2.
				expect(settleGroups.every((group) => group.amounts.every((amount, index) => index === 0 || amount > group.amounts[index - 1]))).toBe(true)
				// Each group is the committed row's floored share (seller: the remainder), and
				// every output is a denomination the pinned keyset can actually sign.
				expect(settleGroups.map((group) => group.amounts.reduce((sum, amount) => sum + amount, 0))).toEqual([
					...floors,
					BID_AMOUNT_SATS - floors.reduce((sum, floor) => sum + floor, 0),
				])
				expect(settleGroups.every((group) => group.amounts.every((amount) => String(amount) in keysetKeys))).toBe(true)
				report.templateOrder = { groups: settleGroups, committedRecipients, sellerLast: true }
				const escrowSpent = await checkProofsSpent(mintUrl, funded)
				expect(escrowSpent.allSpent).toBe(true)
				report.escrowMoved = { inputProofsSpent: escrowSpent.allSpent }

				// ---- 7. The bid, committed by consensus on the admitted lot ----
				// The chain commits the bid only if its settle template reproduces the committed
				// split EXACTLY, and it compares index-by-index (the order pinned above), so a
				// committed bid proves the template the SDK built is the chain's own payout
				// schedule: the escrow lock validated against the chain's committed group key,
				// and the split's recipients/amounts admitted.
				const bidderNostrSk = generateSecretKey()
				const bidderNostrPubkey = getPublicKey(bidderNostrSk)
				const bidResult = await publishArenaBid(
					{ model, status: 'settled', bidder: { pubkey: bidderNostrPubkey, wallet: 'ready' }, raw: String(BID_AMOUNT_SATS) },
					{
						signer: {
							pubkey: bidderNostrPubkey,
							sign: async (template: { kind: number; created_at: number; tags: string[][]; content: string }) =>
								finalizeEvent(template, bidderNostrSk) as unknown as Event,
						},
						publisher: nostrPublisher(pool, RELAY),
						relays: [RELAY],
						now: nowSec(),
						funding,
						fundingTerms,
					},
				)
				expect(bidResult.outcome).toBe('accepted')
				const bidCommit = await pollChainUntil(
					CHAIN_STATE_URL,
					(state) => bidResult.eventId in state.bids,
					BID_COMMIT_DEADLINE_MS,
					`the bid ${bidResult.eventId}`,
				)
				const committedBid = bidCommit.state.bids[bidResult.eventId] as {
					height?: number
					auction?: string
					amount?: number
					wallet?: string
					status?: string
				}
				const lotAfterBid = bidCommit.state.auctions[coordinate] as { highBid?: string; status?: string }
				expect(committedBid.auction).toBe(coordinate)
				expect(committedBid.amount).toBe(BID_AMOUNT_SATS)
				expect(committedBid.wallet).toBe(walletPub)
				expect(lotAfterBid.highBid).toBe(bidResult.eventId)
				expect((bidCommit.state.rejections ?? []).some((rejection) => rejection.event === bidResult.eventId)).toBe(false)
				report.bid = {
					eventId: bidResult.eventId,
					amount: BID_AMOUNT_SATS,
					bidder: bidderNostrPubkey,
					committed: true,
					committingHeight: committedBid.height,
					chainHeightAtPoll: bidCommit.state.height,
					lotStatus: lotAfterBid.status,
					lotHighBid: lotAfterBid.highBid,
					rejections: (bidCommit.state.rejections ?? []).filter((rejection) => rejection.event === bidResult.eventId),
				}

				// ---- 8. The lot closes, a verdict names the bid, and the settle lands the split ----
				// A short lot, so the walk reaches settlement without an hour's timer.
				const closedState = await pollChainUntil(
					CHAIN_STATE_URL,
					(state) => ((state.auctions[coordinate] as { status?: string } | undefined)?.status ?? 'open') !== 'open',
					TEST_TIMEOUT_MS,
					`the close of ${coordinate}`,
				)
				const closedLot = closedState.state.auctions[coordinate] as { status: string; highBid: string }
				expect(closedLot.status).not.toBe('open')
				expect(closedLot.highBid).toBe(bidResult.eventId)
				report.lotClosed = { status: closedLot.status, highBid: closedLot.highBid, height: closedState.state.height }

				// The winner verdict (kind 1445) names the bid, anchored.
				const verdictPoll = await pollRelayForBidReceipts(pool, RELAY, 1445, bidResult.eventId, BID_COMMIT_DEADLINE_MS)
				const verdictEvent = verdictPoll.events[0]
				expect(verdictEvent.content).toContain('winner')
				report.winnerVerdict = {
					eventId: verdictEvent.id,
					height: Number(verdictEvent.tags.find((tag) => tag[0] === 'height')?.[1] ?? 0),
				}

				// The settle receipt (kind 1444) records the payout the committee submitted:
				// each split row its floored share, the seller the remainder.
				const settlePoll = await pollRelayForBidReceipts(pool, RELAY, 1444, bidResult.eventId, 180_000)
				const settleRead = readArenaReceipts(settlePoll.events as ArenaReceiptEventLike[], {})
				const settleReceipt = settleRead.receipts.find(
					(receipt) => receipt.outcome === 'settle' && receipt.bidId === bidResult.eventId,
				)
				if (settleReceipt === undefined) throw new Error(`no verified settle receipt for ${bidResult.eventId}`)
				const payoutTo = (recipient: string) =>
					settleReceipt.outputs.filter((output) => output.recipient === recipient).reduce((sum, output) => sum + (output.amount ?? 0), 0)
				const evenShare = Math.floor((BID_AMOUNT_SATS * EVEN_BPS) / 10_000)
				const oddShare = Math.floor((BID_AMOUNT_SATS * ODD_BPS) / 10_000)
				expect(payoutTo(`02${evenRecipient}`)).toBe(evenShare)
				expect(payoutTo(`02${oddRecipient}`)).toBe(oddShare)
				expect(payoutTo(sellerWallet)).toBe(BID_AMOUNT_SATS - evenShare - oddShare)
				report.settleReceipt = {
					eventId: settleReceipt.eventId,
					bidId: settleReceipt.bidId,
					height: settleReceipt.height,
					outputs: settleReceipt.outputs.map((output) => ({ recipient: output.recipient, amount: output.amount })),
				}

				// The recipient's settle leg at the local mint: the committee's swap spent the
				// escrow, and the split's outputs now exist for the recipient. There is no
				// recipient claim leg yet, so they are observed unspent, not swept.
				const escrowAfterSettle = await checkProofsSpent(mintUrl, funding.proofs)
				expect(escrowAfterSettle.allSpent).toBe(true)
				const splitOutputSecrets = funding.outcome_templates.settle.outputs
					.filter((output) => {
						const data = (JSON.parse(output.secret) as [string, { data: string }])[1].data
						return data === `02${evenRecipient}` || data === `02${oddRecipient}`
					})
					.map((output) => ({ secret: output.secret }))
				const splitOutputStates = await checkProofsSpent(mintUrl, splitOutputSecrets)
				expect([...splitOutputStates.states.values()].every((state) => state === 'unspent')).toBe(true)
				report.recipientLeg = {
					outputs: splitOutputSecrets.length,
					escrowSpent: escrowAfterSettle.allSpent,
					recipientOutputStates: [...splitOutputStates.states.values()],
				}

				console.log(`WS-E live v4v split — ARTIFACTS\n${JSON.stringify(report, null, 2)}`)
			} finally {
				pool.close([RELAY])
			}
		},
		TEST_TIMEOUT_MS,
	)
})

afterAll(() => {
	if (!LIVE) console.log('AUCTIONS_LIVE is unset — the live v4v split end-to-end was skipped.')
})