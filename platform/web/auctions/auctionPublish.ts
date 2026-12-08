/**
 * platform/web/auctions/auctionPublish.ts — the auction publish bindings that leave `src/publish/`.
 *
 * This module is the auction publish composition root. The **listing** is a kind-1440 arena
 * create on the settled protocol (`sdk/commerce/auctions/arena/arenaAuctionCreate.ts`): the CMS form's fields go
 * through one validator, the create is signed by the seller and offered to the relays the
 * arena read reads, and the event it returns is visible to the storefront's auction block,
 * which lists 1440s through `relay/arenaAuctionRead.ts`. The retired kind-30408 tag listing
 * that used to live here is gone — not deprecated, not dual-published — because the two
 * shapes shared no field the other could read.
 *
 * The money paths live in the sibling modules (`auctionPublishRelease`, `auctionPublishBid`,
 * `auctionPublishSettlement`) and are re-exported from here so `src/publish/auctions.tsx`
 * can stay a one-line shim and every existing `@/publish/auctions` consumer keeps working.
 *
 * The winner's claim order (kind 16) and the deletion marker (kind 5) are unchanged; the
 * deletion's `a` tag now names the 1440 coordinate, which is what a create actually publishes.
 */
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import { ArenaCreateRefusalError } from '@sdk/commerce/auctions/auctionPublishValidation'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { walletOps } from '@platform/web/wallet/walletOps'
import { getUser, signNostrEvent, type EventTemplate } from '@platform/web/ndkPublishContext'
import { createWebNostrIo, createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { getReadContext } from '@platform/web/readContext'
import type { EventFilter, EventStorePort } from '@sdk/core'
import { runAuctionWinnerClaimAppAdapter } from '@platform/web/auctions/auctionWorkflowAdapters'
import { createPrivateAuctionClaimMessageForActiveSigner } from '@platform/web/readContext'
import { recordAuctionDeletion } from '@platform/web/auctions/auctionsQuery'
import type { Event } from '@sdk/core/nostr-io'
import { auctionKeys, orderKeys } from '@sdk/core/query/queryKeyFactory'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { v4 as uuidv4 } from 'uuid'
import { auctionFormToCreateInput } from '@sdk/commerce/auctions/auctionPublishValidation'
import type { AuctionFormData } from '@sdk/commerce/auctions/auctionForm'
import type { ArenaCreatePublisher, ArenaCreatePublishResult, ArenaCreateSigner } from '@sdk/commerce/auctions/arena'
// Deep import: the arena barrel is owned elsewhere; this slice adds no export to it.
import { republishArenaCreate, selectArenaRepublishRoot, type StoredArenaCreate } from '@sdk/commerce/auctions/arena/arenaRepublish'
import type { ArenaCreateRules } from '@sdk/commerce/auctions/auctionPublishValidation'
import { createWebArenaParamsRead } from '@platform/web/auctions/relay/arenaParamsRead'
import { resolveEscrowMintUrl } from '@platform/web/chainMint'
import { getArenaParamsHeldVersion, getArenaParamsVersion } from '@sdk/config/app-config'
import { arenaCreateRulesFromParams } from '@sdk/commerce/auctions/arena'
import { publishArenaCreate } from '@sdk/commerce/auctions/arena'
import {
	publishAuctionClaimMarkerToPrivateRelays,
	publishRequired,
	publishRequiredPrivateGiftWrap,
	resolveAuctionClaimBuyerPubkey,
} from './auctionPublishIo'

export {
	type ArenaAuctionMode,
	type AuctionFormData,
	type AuctionV4vSplitRowInput,
	type ArenaV4vSplitRole,
} from '@sdk/commerce/auctions/auctionForm'
export {
	AUCTION_MAX_ANTISNIPE_WINDOW_SEC,
	AUCTION_MAX_DURATION_SEC,
	AUCTION_MIN_ANTISNIPE_WINDOW_SEC,
	AUCTION_MIN_DURATION_SEC,
	AUCTION_V4V_TOTAL_BPS,
	ArenaCreateRefusalError,
	type ArenaCreateRefusal,
} from '@sdk/commerce/auctions/auctionPublishValidation'

// The money paths live in one module per publish step; re-exported here so the module a consumer
// imports (`@platform/web/auctions/auctionPublish`, or the `src/publish/auctions` shim) keeps every
// export the file it replaced had.
export * from './auctionPublishRelease'
export * from './auctionPublishBid'
export * from './auctionPublishSettlement'

/**
 * Publish one kind-1440 arena create for the signed-in seller.
 *
 * The two keys are not one key, and this function is where that is enforced:
 *
 * - the **event** is signed by the seller's Nostr signer (the auth session's capability);
 * - `sellerWallet` is the **wallet spend key's** pubkey, from the wallet seam
 *   (`walletOps.getAuctionBidWalletSigner()`), which is the key the escrow later pays.
 *
 * When the wallet seam answers `null` the create is refused by name
 * (`create.no-seller-wallet`) and nothing is published: a substitute key would name a
 * wallet that does not own the proceeds, and an empty one would name nothing at all.
 */
export const publishAuction = async (formData: AuctionFormData): Promise<string> => {
	const result = await publishAuctionCreate(formData)
	return result.eventId
}

/**
 * The same publish, reporting the whole outcome (event id, `d`, coordinate, and what each
 * relay said) so a caller can route the seller to the new auction instead of guessing its
 * coordinate.
 */
export const publishAuctionCreate = async (formData: AuctionFormData): Promise<ArenaCreatePublishResult> => {
	const capability = getActiveSignerCapability()
	if (capability === null) {
		throw new Error('Sign in to publish an auction: no signer is available.')
	}
	const sellerPubkey = await capability.getPublicKey()
	// Resolve (and, on a wallet that has none yet, create) the wallet spend key before it is
	// read: the signer below is a synchronous cache read, and this ensure retries, so a wallet
	// that was not ready at login can no longer be stranded for the session.
	try {
		await walletOps.ensureAuctionWalletKey()
	} catch (keyErr) {
		console.warn('[wallet] Auction spend key is not available:', keyErr)
	}
	const walletSigner = walletOps.getAuctionBidWalletSigner()
	if (walletSigner === null) {
		// Named, not substituted: see the doc comment above.
		throw new ArenaCreateRefusalError(
			'create.no-seller-wallet',
			'The wallet spend key could not be prepared, so this auction cannot name a seller wallet. Open the wallet, make sure it is ready, and try again.',
		)
	}

	// The chain's trusted mint: a ROOT create must name it, and the chain drops a create that
	// does not ("create must name a mint (mintUrl)"). Read the same kind-1448 params the
	// editor's rules come from, and refuse here rather than publish a lot the chain discards.
	const paramsRead = createWebArenaParamsRead({
		relays: [...webRelayPolicy('query')],
		store: getReadContext().store as unknown as EventStorePort<Event>,
		deadlineMs: 8000,
		expectVersion: getArenaParamsVersion(),
		heldVersion: getArenaParamsHeldVersion(),
	})
	const { params } = await paramsRead()
	if (params === null || params.terms.mint_url === null) {
		throw new ArenaCreateRefusalError(
			'create.no-chain-mint',
			"The chain's auction terms (kind 1448) could not be read, so this lot would not name a mint and the chain would drop it by name. Try again in a moment.",
		)
	}
	const mintUrl = params.terms.mint_url

	// The mint the create NAMES stays the chain's committed `mint_url` — the chain
	// refuses a create that names anything else. But a committed mint the browser
	// cannot reach would make every bid unfundable, so refuse the publish here when
	// no browser-reachable, keyset-verified mint exists for this generation: the
	// chain's own advertised `mint_origin`, else a configured substitute that
	// serves the chain's keyset. The substitute is NOT passed down — only checked.
	const resolution = await resolveEscrowMintUrl({
		mintUrl,
		keysetId: params.terms.keyset_id,
		advertisedOrigin: params.terms.mint_origin,
	})
	if (!resolution.ok) {
		throw new ArenaCreateRefusalError(
			'create.mint-unreachable',
			`This lot cannot be published: ${resolution.message} A lot naming a mint no bidder can reach would be dropped or unfundable. Ask the operator to pin a chain generation whose mint is reachable, or set -mint-origin on the validators.`,
		)
	}

	// `NostrIo` is never closed: it shares the app's pool (`sdkNostrIo.ts`).
	const io = createWebNostrIo()
	return publishArenaCreate(auctionFormToCreateInput(formData), {
		sellerPubkey,
		sellerWallet: walletSigner.pubkey,
		mintUrl,
		signer: {
			pubkey: sellerPubkey,
			sign: async (template) => (await capability.signEvent({ ...template, pubkey: sellerPubkey })) as unknown as Event,
		},
		publisher: { publish: (event) => io.publish(event) },
		// The same relay set the arena read reads, so a published create is a listed auction.
		relays: [...webRelayPolicy('query')],
		now: Math.floor(Date.now() / 1000),
	})
}

/**
 * The chain's published create rules (kind 1448) for the create form's
 * pre-flight, or `null` until a reading arrives.
 *
 * Read once per mount from the same relays the create is published to, and
 * mapped straight through by {@link arenaCreateRulesFromParams}: the editor's
 * pre-flight is the chain's own rules rather than a second hardcoded copy. A
 * `null` return means no anchored reading was available — the form then simply
 * cannot check the rule-based constraints (it does **not** substitute a
 * default), so a create that would break a published rule is caught by the
 * chain's own refusal at publish, exactly as before this reading existed.
 *
 * Reads through the SDK seam (`arenaParamsRead.ts` → `sdk/core/nostr-io`); the
 * read is not cached across sessions because the committee key and the rules
 * live in the same event and both are read fresh where they are used.
 */
export const useArenaCreateRules = (): ArenaCreateRules | null => {
	const query = useQuery({
		queryKey: ['arena', 'create-rules'] as const,
		staleTime: 30_000,
		queryFn: async (): Promise<ArenaCreateRules | null> => {
			const read = createWebArenaParamsRead({
				relays: [...webRelayPolicy('query')],
				store: getReadContext().store as unknown as EventStorePort<Event>,
				expectVersion: getArenaParamsVersion(),
				heldVersion: getArenaParamsHeldVersion(),
			})
			const { params } = await read()
			return params === null ? null : arenaCreateRulesFromParams(params.terms)
		},
	})
	return query.data ?? null
}

export const usePublishAuctionMutation = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: async (formData: AuctionFormData) => publishAuctionCreate(formData),
		onSuccess: async (result) => {
			const user = await getUser()
			const userPubkey = user?.pubkey || ''
			await queryClient.invalidateQueries({ queryKey: auctionKeys.all })
			if (userPubkey) {
				await queryClient.invalidateQueries({ queryKey: auctionKeys.byPubkey(userPubkey) })
			}
			toast.success(`Auction published at ${result.coordinate}`)
		},
		onError: (error) => {
			console.error('Failed to publish auction:', error)
			toast.error(`Failed to publish auction: ${error instanceof Error ? error.message : String(error)}`)
		},
	})
}

// =========================================================================
// Republish — re-offer a stored create the chain has not accepted
// =========================================================================

/** Which stored create to re-offer: the seller whose dashboard asked, and the lot's `d`. */
export interface RepublishAuctionTarget {
	/** The seller's pubkey — the create's author, and the signer. */
	seller: string
	/** The auction's `d` value (its identity within the seller). */
	d: string
}

/** How long the republish's create read waits before it re-offers what it has. */
const REPUBLISH_READ_DEADLINE_MS = 8000

/**
 * Read the seller's stored kind-1440 create(s) for `d` through the app's shared read
 * context (same relay set as every other arena read). The filter is the lot's identity:
 * `authors:[seller]` names the seller's creates and `#d` narrows to this lot.
 *
 * A relay that fails mid-stream is health, not a throw: the read re-offers what arrived,
 * and the selector refuses when nothing did. `createAdmit === null` on a surface covers
 * a create the chain never read and one it is still propagating; this read is
 * deliberately blind to that distinction — it re-offers the create, and the chain's own
 * rules (not this path) decide whether the coordinate may be rooted again.
 */
async function readStoredArenaCreates(target: RepublishAuctionTarget, relays: readonly string[]): Promise<StoredArenaCreate[]> {
	const context = createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, relays, {
		deadlineMs: REPUBLISH_READ_DEADLINE_MS,
	})
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), REPUBLISH_READ_DEADLINE_MS)
	const byId = new Map<string, StoredArenaCreate>()
	try {
		const filters: EventFilter[] = [{ kinds: [ARENA_AUCTION_CREATE_KIND], authors: [target.seller], '#d': [target.d] }]
		for await (const item of context.stream(filters, { signal: controller.signal, bounded: true })) {
			if (item.type !== 'event') break
			const event = item.event
			if (typeof event.id === 'string' && event.id.length > 0) {
				byId.set(event.id, {
					id: event.id,
					pubkey: event.pubkey,
					created_at: event.created_at,
					tags: event.tags,
					content: event.content,
				})
			}
		}
	} catch {
		// A relay that fails mid-stream is health, not a throw: re-offer what arrived.
	} finally {
		clearTimeout(timer)
	}
	return [...byId.values()]
}

/**
 * The I/O the republish needs, injected so the selector and the refusals are testable
 * without a socket. `read` is the only network seam; the production wiring is
 * {@link republishAuction}.
 */
export interface RepublishAuctionDeps {
	read: (target: RepublishAuctionTarget, relays: readonly string[]) => Promise<StoredArenaCreate[]>
	signer: ArenaCreateSigner
	publisher: ArenaCreatePublisher
	relays: readonly string[]
	now: number
}

/**
 * Re-offer the seller's stored create for `d`: select the root form
 * ({@link selectArenaRepublishRoot}: no `e` tag preferred, then the smallest
 * `created_at`), then publish it verbatim with a fresh `created_at`. Throws when no
 * stored create was read, and — through {@link republishArenaCreate} — when no relay
 * accepts the re-offer, so a caller never treats an unaccepted republish as listed.
 */
export async function republishStoredAuctionCreate(
	target: RepublishAuctionTarget,
	deps: RepublishAuctionDeps,
): Promise<ArenaCreatePublishResult> {
	const creates = await deps.read(target, deps.relays)
	const root = selectArenaRepublishRoot(creates)
	if (root === null) {
		throw new Error(
			`No stored auction create for ${target.seller}:${target.d} was found on the configured relays, so there is nothing to republish.`,
		)
	}
	return republishArenaCreate(root, {
		signer: deps.signer,
		publisher: deps.publisher,
		relays: deps.relays,
		now: deps.now,
	})
}

/**
 * The production wiring behind {@link useRepublishAuctionMutation}: read through the
 * app's shared read context, sign with the active signer's capability, publish through
 * the shared `NostrIo` — the same signer/publisher/relay resolution as
 * {@link publishAuctionCreate}.
 */
export const republishAuction = async (target: RepublishAuctionTarget): Promise<ArenaCreatePublishResult> => {
	const capability = getActiveSignerCapability()
	if (capability === null) {
		throw new Error('Sign in to republish an auction: no signer is available.')
	}
	const sellerPubkey = await capability.getPublicKey()
	if (sellerPubkey !== target.seller) {
		throw new Error('You can only republish your own auctions.')
	}

	// `NostrIo` is never closed: it shares the app's pool (`sdkNostrIo.ts`).
	const io = createWebNostrIo()
	const relays = [...webRelayPolicy('query')]
	return republishStoredAuctionCreate(target, {
		read: readStoredArenaCreates,
		signer: {
			pubkey: sellerPubkey,
			sign: async (template) => (await capability.signEvent({ ...template, pubkey: sellerPubkey })) as unknown as Event,
		},
		publisher: { publish: (event) => io.publish(event) },
		relays,
		now: Math.floor(Date.now() / 1000),
	})
}

/**
 * Re-publish one of the seller's auctions to the relays with a fresh `created_at`, so a
 * lot the chain has not accepted yet can be re-offered. Invalidates the auction queries
 * the same way {@link usePublishAuctionMutation} does, so the seller dashboard refetches.
 */
export const useRepublishAuctionMutation = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: async (target: RepublishAuctionTarget) => republishAuction(target),
		onSuccess: async (result) => {
			const user = await getUser()
			const userPubkey = user?.pubkey || ''
			await queryClient.invalidateQueries({ queryKey: auctionKeys.all })
			if (userPubkey) {
				await queryClient.invalidateQueries({ queryKey: auctionKeys.byPubkey(userPubkey) })
			}
			toast.success(`Auction republished at ${result.coordinate}`)
		},
		onError: (error) => {
			console.error('Failed to republish auction:', error)
			toast.error(`Failed to republish auction: ${error instanceof Error ? error.message : String(error)}`)
		},
	})
}

/**
 * Publish a NIP-09 deletion for one of the seller's auctions.
 *
 * The `a` tag names the **1440** coordinate, which is what a create publishes. Two honest
 * limits, both outside the create path: a regular kind cannot be deleted by coordinate alone
 * (`sdk/core/event-store/mergeRules.ts` only applies `a` deletions to addressable kinds), and
 * no CMS surface calls this action today — it is kept as the only delete entry point rather
 * than deleted mid-slice.
 */
export const deleteAuction = async (auctionDTag: string): Promise<boolean> => {
	const user = await getUser()
	if (!user?.pubkey) throw new Error('No active user')

	const template: EventTemplate = {
		kind: 5,
		content: 'Auction deleted',
		tags: [['a', `${ARENA_AUCTION_CREATE_KIND}:${user.pubkey}:${auctionDTag}`]],
		created_at: Math.floor(Date.now() / 1000),
	}

	const event = await signNostrEvent(template)
	await publishRequired(event)
	await recordAuctionDeletion(event)
	return true
}

export const useDeleteAuctionMutation = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: async (auctionDTag: string) => deleteAuction(auctionDTag),
		onSuccess: async (_success, auctionDTag) => {
			const user = await getUser()
			const userPubkey = user?.pubkey || ''

			await queryClient.invalidateQueries({ queryKey: auctionKeys.all })
			if (userPubkey) {
				await queryClient.invalidateQueries({ queryKey: auctionKeys.byPubkey(userPubkey) })
			}
			toast.success('Auction deleted successfully')
		},
		onError: (error) => {
			console.error('Failed to delete auction:', error)
			toast.error(`Failed to delete auction: ${error instanceof Error ? error.message : String(error)}`)
		},
	})
}

// ---------------------------------------------------------------------------
// Auction Claim Order — winner submits shipping address after settlement
// ---------------------------------------------------------------------------

export interface AuctionClaimFormData {
	auctionEventId: string
	auctionCoordinates: string
	verdictEventId: string
	sellerPubkey: string
	finalAmount: number
	shippingAddress: {
		name: string
		firstLineOfAddress: string
		city: string
		zipPostcode: string
		country: string
		additionalInformation?: string
	}
	email?: string
	phone?: string
	notes?: string
}

/**
 * Creates a Kind 16 order event that references the won auction.
 * This is identical to a normal order creation but uses an `a` tag
 * pointing at the auction coordinate and an `e` tag pointing at the
 * winning verdict event instead of product `item` tags.
 */
export const publishAuctionClaimOrder = async (formData: AuctionClaimFormData): Promise<string> => {
	const buyerPubkey = await resolveAuctionClaimBuyerPubkey()
	const orderId = uuidv4()
	const createdAt = Math.floor(Date.now() / 1000)
	const claimFields = {
		orderId,
		auctionCoordinates: formData.auctionCoordinates,
		auctionEventId: formData.auctionEventId,
		verdictEventId: formData.verdictEventId,
		buyerPubkey,
		sellerPubkey: formData.sellerPubkey,
		totalAmountSats: formData.finalAmount,
		shippingAddress: formData.shippingAddress,
		email: formData.email,
		phone: formData.phone,
		notes: formData.notes,
	}

	const outcome = await runAuctionWinnerClaimAppAdapter({
		claim: {
			orderId,
			auctionCoordinate: claimFields.auctionCoordinates,
			auctionEventId: claimFields.auctionEventId,
			verdictEventId: claimFields.verdictEventId,
			buyerPubkey: claimFields.buyerPubkey,
			sellerPubkey: claimFields.sellerPubkey,
			finalAmount: claimFields.totalAmountSats,
			shippingAddress: claimFields.shippingAddress,
			email: claimFields.email,
			phone: claimFields.phone,
			notes: claimFields.notes,
			createdAt,
		},
		ports: {
			createPrivateDelivery: async (payload) =>
				createPrivateAuctionClaimMessageForActiveSigner({
					orderId: payload.orderId,
					auctionCoordinates: payload.auctionCoordinate,
					auctionEventId: payload.auctionEventId,
					verdictEventId: payload.verdictEventId,
					buyerPubkey: payload.buyerPubkey,
					sellerPubkey: payload.sellerPubkey,
					totalAmountSats: payload.finalAmount,
					shippingAddress: payload.shippingAddress,
					email: payload.email,
					phone: payload.phone,
					notes: payload.notes,
					createdAt,
				}),
			publishPrivateDelivery: async (privateClaim) => ({
				eventId: privateClaim.giftWrap.id,
				acceptedRelays: await publishRequiredPrivateGiftWrap(privateClaim.giftWrap),
			}),
			signMarker: signNostrEvent,
			publishMarker: publishAuctionClaimMarkerToPrivateRelays,
		},
	})
	if (outcome.status === 'published') return outcome.markerEventId
	if (outcome.status === 'failed') {
		throw new Error(`Auction claim failed during ${outcome.phase}: ${outcome.error}`)
	}
	throw new Error(
		`Auction claim is partial during ${outcome.phase}; encrypted delivery ${outcome.privateDeliveryEventId} was published to ` +
			`${outcome.acceptedRelays.length} relay(s), but its public marker was not confirmed: ${outcome.error}`,
	)
}

export const usePublishAuctionClaimOrderMutation = () => {
	const queryClient = useQueryClient()

	return useMutation({
		mutationFn: publishAuctionClaimOrder,
		onSuccess: async (_orderId, variables) => {
			await queryClient.invalidateQueries({ queryKey: auctionKeys.settlements(variables.auctionEventId) })
			await queryClient.invalidateQueries({ queryKey: auctionKeys.details(variables.auctionEventId) })
			await queryClient.invalidateQueries({ queryKey: orderKeys.all })
			const user = await getUser()
			if (user?.pubkey) {
				await queryClient.invalidateQueries({ queryKey: orderKeys.byBuyer(user.pubkey) })
				await queryClient.invalidateQueries({ queryKey: orderKeys.byPubkey(user.pubkey) })
			}
			toast.success('Shipping details submitted — the seller has been notified')
		},
		onError: (error) => {
			console.error('Failed to submit auction claim:', error)
			toast.error(`Failed to submit claim: ${error instanceof Error ? error.message : String(error)}`)
		},
	})
}
