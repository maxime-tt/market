/**
 * `scripts/auctions/live-app-courier.test.ts` — the app is its own courier.
 *
 * Opt-in (`AUCTIONS_LIVE=1`). Requires the live chain gateway, relay and mint
 * already running — this test starts nothing.
 *
 * ## What it proves
 *
 * With the facilitator **stopped** (stop it before running this test; restart it
 * after), a bidder's own wallet executes the committed settlement:
 *
 *  1. read the escrow terms (1448), publish a short lot and a funded bid (1441);
 *  2. wait for the chain's kind-1451 committee signature for that bid's settle;
 *  3. verify it **the way the facilitator does** with the real app modules:
 *     digest recompute, roster signer, BIP-340 against the FROST group key, an
 *     anchor no higher than the committed kind-1447, the 2-of-2 SIG_ALL escrow
 *     lock shape, and both signatures over the recomputed digest
 *     (`parseArenaCommitteeSignatureEvent` + `verifyArenaSettlementCommitment`);
 *  4. `executeArenaSettlement` POSTs the committed swap, unblinds with the
 *     template's public `r`, receives this wallet's outputs and publishes the
 *     kind-1452 carrier;
 *  5. the chain ingests the carrier and publishes the settle receipt (1444);
 *  6. `createArenaReceiptClaims` claims it into the wallet — balance rises by the
 *     escrow — and a second run claims nothing (`arena.claim.already_claimed`).
 *
 * Non-authoritative and idempotent: a second `executeArenaSettlement` sees the
 * escrow SPENT at the mint and refuses `execute.escrow_spent` instead of moving
 * money twice. The mint and the chain are the arbiters.
 *
 * Re-run:
 *
 *     AUCTIONS_LIVE=1 bun test scripts/auctions/live-app-courier.test.ts
 */
import { describe, expect, test } from 'bun:test'
import { SimplePool } from 'nostr-tools/pool'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '@noble/hashes/utils.js'
import { MintQuoteState, Wallet, schnorrSignDigest } from '@cashu/cashu-ts'
import type { Event } from '@sdk/core/nostr-io'
import type { NostrEventLike } from '@sdk/core'
import { createEventReadContext, createMemoryEventStore, type EventReadContext } from '@sdk/core/event-store'
import { readArenaParams } from '@platform/web/auctions/relay/arenaParamsRead'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_SETTLE_KIND,
	ARENA_COMMITTEE_SIGNATURE_KIND,
	ARENA_LOT_STATE_KIND,
} from '@sdk/commerce/auctions/constants'
import {
	arenaWalletPubkey,
	assembleArenaBidFunding,
	decodeArenaEvent,
	findAuction,
	parseArenaBidFundingContent,
	parseArenaCommitteeSignatureEvent,
	parseArenaSettlementCarrierEvent,
	projectArenaEvents,
	publishArenaBid,
	publishArenaCreate,
	readArenaReceipts,
	selectArenaOutcomeTemplate,
	toAuctionDetailModel,
	type ArenaBidFundPorts,
	type ArenaBidSigner,
	type ArenaParamsTerms,
	type ArenaWalletSpendSigner,
	type ArenaAuctionDetailModel,
} from '@sdk/commerce/auctions/arena'
import {
	ARENA_EXECUTE_REFUSAL_ESCROW_SPENT,
	ArenaSettlementExecuteError,
	arenaClaimMoveKey,
	createArenaReceiptRestore,
	executeArenaSettlement,
	runArenaClaimSweep,
	verifyArenaSettlementCommitment,
	type ArenaClaimMoveFacts,
	type ArenaClaimSweepHost,
	type ArenaSettlementExecuteHost,
} from '@sdk/commerce/auctions/arena'
import {
	createArenaReceiptClaims,
	loadArenaReceiptClaimRecord,
	saveArenaReceiptClaimRecord,
	type ArenaReceiptClaimsHost,
} from '@sdk/commerce/auctions/arena'
import {
	checkProofsSpent,
	escrowManagerForSource,
	fetchChainState,
	installLocalStorageShim,
	nostrPublisher,
	nowSec,
	pollChainUntil,
	pollRelayForBidReceipts,
	sleep,
	trackedWallet,
} from './liveArenaHarness'

const LIVE = process.env.AUCTIONS_LIVE === '1'
const RELAY = process.env.AUCTIONS_LIVE_RELAY ?? 'wss://relay.playday.it'
const CHAIN_STATE_URL = process.env.AUCTIONS_LIVE_CHAIN_STATE ?? 'http://127.0.0.1:8090/api/state'

const CREATE_COMMIT_DEADLINE_MS = 60_000
const BID_COMMIT_DEADLINE_MS = 90_000
const MINT_QUOTE_DEADLINE_MS = 30_000
const SIGNATURE_DEADLINE_MS = 420_000
const RECEIPT_DEADLINE_MS = 120_000
const TEST_TIMEOUT_MS = 720_000

const BID_SATS = 64
const MIN_INCREMENT_SATS = 8
/** Short enough for the walk, long enough that the bid lands before the close. */
const DURATION_SEC = 120

describe('live app courier — the app settles its own bid with the facilitator stopped', () => {
	test.skipIf(!LIVE)(
		'verifies the committee signature, swaps, carries the 1452, and claims once',
		async () => {
			installLocalStorageShim()
			const pool = new SimplePool()
			const report: Record<string, unknown> = { relay: RELAY, chainStateUrl: CHAIN_STATE_URL }
			try {
				// ---- 1. The escrow terms, read the app's way ----
				const store = createMemoryEventStore()
				const stream: EventReadContext<NostrEventLike>['stream'] = async function* () {
					const raw = await pool.querySync([RELAY], { kinds: [1448] }, { maxWait: 8000 })
					for (const event of raw) yield { type: 'event', event: event as unknown as NostrEventLike }
					yield { type: 'caught-up', info: { eose: [RELAY], pending: [], complete: true } }
				}
				const { params: read } = await readArenaParams({ context: createEventReadContext({ store, stream }), deadlineMs: 8000 })
				if (read === null) throw new Error(`no anchored arena.params.v1 reading arrived on ${RELAY}`)
				const terms: ArenaParamsTerms = read.terms
				if (typeof terms.mint_url !== 'string' || typeof terms.keyset_id !== 'string' || typeof terms.group_key !== 'string') {
					throw new Error('the params reading is missing mint_url / keyset_id / group_key')
				}
				const mintUrl = terms.mint_url
				report.params = { eventId: read.eventId, height: read.height, mintUrl, keysetId: terms.keyset_id, groupKey: terms.group_key }

				// ---- 2. A lot from a fresh seller whose payout key is OUR wallet ----
				const sellerSk = generateSecretKey()
				const sellerPubkey = getPublicKey(sellerSk)
				const walletPrivate = bytesToHex(generateSecretKey())
				const walletPub = arenaWalletPubkey(walletPrivate)
				const cashuWallet = new Wallet(mintUrl)
				await cashuWallet.loadMint()

				const d = `wsc-courier-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
				const coordinate = `1440:${sellerPubkey}:${d}`
				const publisher = nostrPublisher(pool, RELAY)
				const createResult = await publishArenaCreate(
					{
						auctionId: d,
						title: 'WS-C live app courier lot',
						description: 'Published by scripts/auctions/live-app-courier.test.ts.',
						imageUrl: 'https://picsum.photos/seed/wsc-courier/200',
						category: 'Test',
						name: 'WS-C live',
						startPrice: String(BID_SATS),
						minIncrement: String(MIN_INCREMENT_SATS),
						mode: 'fixed',
						windowSec: '',
						durationSec: DURATION_SEC,
						v4vSplit: [],
					},
					{
						sellerPubkey,
						sellerWallet: walletPub,
						mintUrl,
						signer: {
							pubkey: sellerPubkey,
							sign: async (template: { kind: number; created_at: number; tags: string[][]; content: string }) =>
								finalizeEvent(template, sellerSk) as unknown as Event,
						},
						publisher,
						relays: [RELAY],
						now: nowSec(),
					},
				)
				report.lot = { eventId: createResult.eventId, coordinate, seller: sellerPubkey, sellerWallet: walletPub }
				expect(createResult.outcome).toBe('accepted')
				await pollChainUntil(CHAIN_STATE_URL, (state) => coordinate in state.auctions, CREATE_COMMIT_DEADLINE_MS, `the lot ${coordinate}`)

				// The model the bid is assembled against, from the app's own projection —
				// the create **and** the chain's create-admission (1449), which is the gate
				// that makes a lot biddable. Without the admission the projection is
				// `unaccepted` and `checkArenaBid` refuses by name.
				let model: ArenaAuctionDetailModel | null = null
				const modelDeadline = Date.now() + 30_000
				while (model === null) {
					const [rawCreate] = await pool.querySync([RELAY], { ids: [createResult.eventId] }, { maxWait: 8000 })
					if (!rawCreate) throw new Error(`the create ${createResult.eventId} is not on the relay`)
					const admitEvents = await pool.querySync(
						[RELAY],
						{ kinds: [ARENA_LOT_STATE_KIND], '#auction': [coordinate], limit: 10 },
						{ maxWait: 8000 },
					)
					const decodedCreate = decodeArenaEvent(rawCreate as unknown as NostrEventLike, RELAY)
					if (!decodedCreate.ok) throw new Error(`the read gate refused our own create: ${decodedCreate.refusal}`)
					const decodedAdmits = admitEvents
						.map((event) => decodeArenaEvent(event as unknown as NostrEventLike, RELAY))
						.flatMap((entry) => (entry.ok && entry.event.type === 'create-admit' ? [entry.event] : []))
					const view = findAuction(projectArenaEvents([decodedCreate.event, ...decodedAdmits]), coordinate)
					if (view !== null) {
						const candidate = toAuctionDetailModel(view, { now: nowSec(), status: 'settled' })
						if (candidate.phase !== 'unaccepted') model = candidate
					}
					if (model === null) {
						if (Date.now() > modelDeadline) throw new Error(`the create admission for ${coordinate} did not read within 30s`)
						await sleep(1000)
					}
				}

				// ---- 3. Fund the bidder wallet and lock the escrow ----
				const quote = await cashuWallet.createMintQuoteBolt11(BID_SATS)
				let quoteState = quote.state
				const mintDeadline = Date.now() + MINT_QUOTE_DEADLINE_MS
				while (quoteState !== MintQuoteState.PAID && quoteState !== MintQuoteState.ISSUED) {
					if (Date.now() > mintDeadline)
						throw new Error(`the mint quote ${quote.quote} was not PAID/ISSUED in ${MINT_QUOTE_DEADLINE_MS} ms`)
					await sleep(300)
					quoteState = (await cashuWallet.checkMintQuoteBolt11(quote.quote)).state
				}
				const funded = await cashuWallet.mintProofsBolt11(BID_SATS, quote)
				const source = trackedWallet(mintUrl, funded)
				const walletSigner: ArenaWalletSpendSigner = {
					pubkey: walletPub,
					signDigest: (digestHex: string) => schnorrSignDigest(digestHex, walletPrivate),
				}
				const bidderNostrSk = generateSecretKey()
				const bidderNostrPubkey = getPublicKey(bidderNostrSk)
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
				const { funding, fundingTerms } = await assembleArenaBidFunding({ model, amount: BID_SATS, now: nowSec() }, ports)
				const bidSigner: ArenaBidSigner = {
					pubkey: bidderNostrPubkey,
					sign: async (template: { kind: number; created_at: number; tags: string[][]; content: string }) =>
						finalizeEvent(template, bidderNostrSk) as unknown as Event,
				}
				const bidResult = await publishArenaBid(
					{ model, status: 'settled', bidder: { pubkey: bidderNostrPubkey, wallet: 'ready' }, raw: String(BID_SATS) },
					{ signer: bidSigner, publisher, relays: [RELAY], now: nowSec(), funding, fundingTerms },
				)
				expect(bidResult.outcome).toBe('accepted')
				await pollChainUntil(
					CHAIN_STATE_URL,
					(state) => bidResult.eventId in state.bids,
					BID_COMMIT_DEADLINE_MS,
					`the bid ${bidResult.eventId}`,
				)
				report.bid = { eventId: bidResult.eventId, wallet: walletPub, amount: BID_SATS, locktime: funding.locktime }
				expect(source.balance()).toBe(0) // the whole escrow left the wallet

				// ---- 4. The chain's kind-1451 for this bid's settle ----
				const signaturePoll = await pollRelayForBidReceipts(
					pool,
					RELAY,
					ARENA_COMMITTEE_SIGNATURE_KIND,
					bidResult.eventId,
					SIGNATURE_DEADLINE_MS,
				)
				const signatureEvent = signaturePoll.events[0]
				// The bid event, read back: the committed escrow and the settle template.
				const [rawBid] = await pool.querySync([RELAY], { ids: [bidResult.eventId] }, { maxWait: 8000 })
				if (!rawBid) throw new Error(`the bid ${bidResult.eventId} is not on the relay`)
				const bidFunding = parseArenaBidFundingContent({ content: rawBid.content, kind: ARENA_AUCTION_BID_KIND })
				const settleTemplate = selectArenaOutcomeTemplate(bidFunding, 'settle')
				// Verify the 1451 the way the facilitator does, with the committed tip as the anchor bound.
				const chain = await fetchChainState(CHAIN_STATE_URL)
				const roster = terms.validators?.map((validator) => validator.pubkey) ?? null
				const parsed = parseArenaCommitteeSignatureEvent(
					{
						id: signatureEvent.id,
						pubkey: signatureEvent.pubkey,
						kind: signatureEvent.kind,
						created_at: signatureEvent.created_at,
						tags: signatureEvent.tags,
						content: signatureEvent.content,
						sig: signatureEvent.sig,
					},
					{ roster, groupKey: terms.group_key, highestCommittedHeight: chain.height },
				)
				expect(parsed.bid).toBe(bidResult.eventId)
				expect(parsed.outcome).toBe('settle')
				const verified = verifyArenaSettlementCommitment({
					escrow: bidFunding.proofs,
					template: settleTemplate,
					committeeSignature: parsed.signature,
					committeeGroupPubkey: terms.group_key,
					nowSec: chain.time,
				})
				report.verification = {
					height: parsed.height,
					digest: verified.digest,
					locktime: verified.locktime,
					bidderWallet: verified.bidderWallet,
				}

				// ---- 5. The app swaps, unblinds, receives and publishes the 1452 ----
				const publishedCarriers: string[] = []
				const publishedCarrierEvents: Parameters<typeof parseArenaSettlementCarrierEvent>[0][] = []
				const executeHost: ArenaSettlementExecuteHost = {
					mint: { cashuWalletForMint: async () => ({ cashuWallet, keysetId: terms.keyset_id as string }) },
					getWallet: () => source,
					isWalletReady: () => true,
					getWalletP2pk: () => walletPub,
					getWalletPrivkey: (pubkey) => (pubkey === walletPub ? walletPrivate : null),
					getExpectedMintUrl: () => mintUrl,
					getWalletMints: () => [mintUrl],
					getExpectedKeysetId: () => terms.keyset_id,
					getCommitteeGroupKey: () => terms.group_key,
					getChainTimeSec: () => chain.time,
					getCourierPubkey: () => bidderNostrPubkey,
					publishCarrier: async (draft) => {
						const signed = finalizeEvent(
							{ kind: draft.kind, created_at: draft.created_at, tags: draft.tags, content: draft.content },
							bidderNostrSk,
						)
						await Promise.any(pool.publish([RELAY], signed as unknown as Parameters<SimplePool['publish']>[1]))
						publishedCarriers.push(signed.id)
						publishedCarrierEvents.push(signed as unknown as Parameters<typeof parseArenaSettlementCarrierEvent>[0])
					},
					now: () => nowSec(),
				}
				// ---- 5. The app's own claim order runs: restore → swap (+1452) → receive → record ----
				const claimHost: ArenaReceiptClaimsHost = {
					getWallet: () => source,
					isWalletReady: () => true,
					mint: { cashuWalletForMint: async () => ({ cashuWallet, keysetId: terms.keyset_id as string }) },
					getWalletP2pk: () => walletPub,
					getWalletPrivkey: (pubkey) => (pubkey === walletPub ? walletPrivate : null),
					getExpectedMintUrl: () => mintUrl,
					getWalletMints: () => [mintUrl],
					getExpectedKeysetId: () => terms.keyset_id,
					getClaimRecord: () => loadArenaReceiptClaimRecord('live-app-courier'),
					setClaimRecord: (record) => saveArenaReceiptClaimRecord(record, 'live-app-courier'),
					refresh: async () => {},
					now: () => Date.now(),
				}
				const claims = createArenaReceiptClaims(claimHost)
				const restore = createArenaReceiptRestore(claimHost)
				const facts: ArenaClaimMoveFacts = {
					moveKey: arenaClaimMoveKey(bidResult.eventId, 'settle'),
					bidId: bidResult.eventId,
					outcome: 'settle',
					auctionId: coordinate,
					receipt: null,
					template: settleTemplate,
					escrow: bidFunding.proofs,
					committeeSignature: parsed.signature,
					escrowUnspent: true,
				}
				const sweepHost: ArenaClaimSweepHost = {
					claims,
					restore,
					execute: (input) =>
						executeArenaSettlement(executeHost, {
							bid: input.bidId,
							outcome: input.outcome,
							escrow: input.escrow,
							template: input.template,
							committeeSignature: input.committeeSignature,
						}),
					getClaimRecord: () => loadArenaReceiptClaimRecord('live-app-courier'),
					setClaimRecord: (record) => saveArenaReceiptClaimRecord(record, 'live-app-courier'),
					refresh: async () => {},
					now: () => Date.now(),
				}
				const balanceBeforeSwap = source.balance()
				const run = await runArenaClaimSweep([facts], sweepHost)
				const balanceAfterSwap = source.balance()
				report.sweep = {
					claimed: run.claimed,
					refusals: run.refusals,
					moves: run.moves,
					balanceBeforeSwap,
					balanceAfterSwap,
					carrierIds: publishedCarriers,
				}
				expect(run.claimed).toHaveLength(1)
				expect(run.claimed[0].outcome).toBe('settle')
				expect(balanceAfterSwap - balanceBeforeSwap).toBe(BID_SATS)
				expect(publishedCarriers).toHaveLength(1)
				const carrier = parseArenaSettlementCarrierEvent(publishedCarrierEvents[0])
				expect(carrier.outcome).toBe('settle')
				expect(carrier.total).toBe(BID_SATS)
				expect(carrier.outputs.every((output) => output.recipient === walletPub)).toBe(true)
				report.carrier = { eventId: carrier.eventId, total: carrier.total, outputs: carrier.outputs.length }

				// The mint agrees the escrow moved: idempotence is wired to the wire fact.
				const spent = await checkProofsSpent(mintUrl, bidFunding.proofs)
				report.escrowSpent = spent.allSpent
				expect(spent.allSpent).toBe(true)

				// A second sweep finds the move recorded and claims nothing (at-most-once).
				const secondSweep = await runArenaClaimSweep([facts], sweepHost)
				report.secondSweep = { claimed: secondSweep.claimed, refusals: secondSweep.refusals, skipped: secondSweep.skipped }
				expect(secondSweep.claimed).toEqual([])
				expect(secondSweep.skipped).toBe(1)
				expect(source.balance()).toBe(balanceAfterSwap)

				// A direct second execution cannot move the same money twice: the mint
				// reports the escrow SPENT and the executor refuses by name.
				const directSecond = await executeArenaSettlement(executeHost, {
					bid: bidResult.eventId,
					outcome: 'settle',
					escrow: bidFunding.proofs,
					template: settleTemplate,
					committeeSignature: parsed.signature,
				}).then(
					() => 'moved-again',
					(error: unknown) => (error instanceof ArenaSettlementExecuteError ? error.refusal : String(error)),
				)
				expect(directSecond).toBe(ARENA_EXECUTE_REFUSAL_ESCROW_SPENT)

				// ---- 6. The chain records the settle receipt (1444) from our 1452 ----
				const receiptPoll = await pollRelayForBidReceipts(pool, RELAY, ARENA_AUCTION_SETTLE_KIND, bidResult.eventId, RECEIPT_DEADLINE_MS)
				const { receipts } = readArenaReceipts(receiptPoll.events)
				const settleReceipt = receipts.find((receipt) => receipt.bidId === bidResult.eventId && receipt.outcome === 'settle')
				if (settleReceipt === undefined) throw new Error(`the chain published no settle receipt for ${bidResult.eventId}`)
				report.receipt = { eventId: settleReceipt.eventId, height: settleReceipt.height, outputs: settleReceipt.outputs.length }

				// ---- 7. The receipt claim names the already-claimed state, not a second claim ----
				const claimRun = await claims.claimReceipts([settleReceipt])
				report.claim = { claimed: claimRun.claimed, refusals: claimRun.refusals, balance: source.balance() }
				expect(claimRun.claimed).toEqual([])
				expect(claimRun.refusals.map((entry) => entry.refusal)).toEqual(['arena.claim.already_claimed'])

				console.log(`WS-C live app courier — ARTIFACTS\n${JSON.stringify(report, null, 2)}`)
			} finally {
				pool.close([RELAY])
			}
		},
		TEST_TIMEOUT_MS,
	)
})
