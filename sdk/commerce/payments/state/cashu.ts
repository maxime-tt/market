/**
 * sdk/config/cashu.ts — the Cashu wallet state and actions, on the generic state primitive.
 *
 * The state and action surface moved here from `src/lib/stores/cashu.ts` (store drain B4e) and are rebuilt
 * on `sdk/core/state` instead of a `@tanstack/store` `Store`. The public surface the app already imports is
 * unchanged — `CashuState`, the deposit-phase vocabulary, the pure deposit helpers and the whole
 * `cashuActions` surface keep their semantics; only the mechanism underneath is now the shared primitive.
 *
 * **The signed-in identity is a parameter, not an ambient read.** The source module read
 * `authStore.state.user?.pubkey`, an app store this module cannot reach from `sdk/`. Here the assembly
 * supplies a `getPubkey` accessor to `createCashuStore`, and every identity-scoped read resolves it **per
 * call** so an account switch is picked up rather than frozen at construction — the shape
 * `@sdk/commerce/payments/wallet/walletKeyStorage` uses. No `@/`, `@platform/`, `@ui/`, `@tanstack/` or
 * `react` specifier appears in this module.
 *
 * **This module holds no React and no `@tanstack/store`.** The `Store`-shaped adapter a
 * `useStore(cashuStore)` consumer needs lives in the shim `src/lib/stores/cashu.ts`, which is the assembly:
 * it supplies the auth accessor, creates the one store and mirrors the primitive into a tanstack `Store`
 * (bidirectional, because `src/lib/stores/walletOps.ts` and the tests write it directly with
 * `cashuStore.setState`).
 *
 * Persistence is unchanged: the pending-token list and the default mint are written by the EXPLICIT actions
 * through the user-scoped storage (`@sdk/commerce/payments/wallet/storage`), NOT through the primitive's
 * storage seam, so the primitive is used in memory and the action-driven persistence is preserved verbatim.
 */

import { createStateStore } from '../../../core/state'
import type { StateStore } from '../../../core/state'
// coco (~400 KB with its IndexedDB store) loads when the wallet starts, not with the
// first screen (ADR-0037). The store itself needs only the type.
import type { Manager } from '@cashu/coco-core'
const loadCoco = () => import('@cashu/coco-core')
import { decode as decodeBolt11 } from 'light-bolt11-decoder'
import { getMintHostname } from '../display'
import type { ChainMintResolution, ChainMintResolver } from '../chainMint'
import { LEGACY_PENDING_TOKENS_KEY } from '../wallet/legacyStorage'
import { loadUserData, removeUserData, saveUserData, type SaveUserDataOptions } from '../wallet/storage'
import type { PendingToken } from '../wallet/types'
import { createCocoWalletSource, type CashuWalletSource } from '../wallet/cashuWalletSource'
import {
	type CocoDepositQuote,
	DEPOSIT_CONFIRMATION_TIMEOUT_LABEL,
	type DepositMintQuoteClient,
	createCocoDepositQuote,
	getDepositConfirmationTimeoutMessage,
	toCocoDepositManager,
} from '../wallet/depositQuote'

const CASHU_SEED_KEY = 'cashu_wallet_seed'
const PENDING_TOKENS_KEY = 'cashu_pending_tokens'
/**
 * The mint a deposit falls back to when the caller names none. A key of this store's own: the
 * session lives here now, and the previous store's key is deliberately not carried over (it was
 * never written by anything but a superseded build), so a stale value cannot silently pick a
 * deposit mint.
 */
const DEFAULT_MINT_KEY = 'cashu_default_mint'

/** The app's deposit confirmation window. Same value the NIP-60 deposit path used. */
export const CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS = 15_000
/** How long a deposit waits for the wallet to register its mint before asking for the quote anyway. */
export const CASHU_DEPOSIT_MINT_ADD_TIMEOUT_MS = 5_000

const AUCTION_DEPOSIT_PADDING_RATE = 0.005
const AUCTION_DEPOSIT_MIN_PADDING_SATS = 5
const AUCTION_DEPOSIT_MAX_PADDING_SATS = 100
const AUCTION_MINT_QUOTE_FEE_MIN_CAP_SATS = 25
const AUCTION_MINT_QUOTE_FEE_RELATIVE_CAP_RATE = 0.1
const AUCTION_MINT_QUOTE_FEE_ABSOLUTE_CAP_SATS = 2000

// Re-export for backward compatibility
export type { PendingToken }

/**
 * What the assembly may inject into the store.
 *
 * The wallet's first mint is the chain's mint, and the chain's committed `mint_url` can be a
 * loopback URL a browser may not reach. Deciding which origin to use — and verifying it serves
 * the chain's keyset — is `@sdk/commerce/payments/chainMint`'s job, wired by the host
 * (`@platform/web/chainMint`), so this module (which holds no relay read and no config read)
 * never guesses a mint.
 */
export interface CashuStoreOptions {
	/** The chain-mint resolver; absent means seeding the first mint is not attempted. */
	resolveMintSeed?: ChainMintResolver
}

/**
 * A deposit's lifecycle. These are DISTINCT states on purpose — a deposit that has been
 * requested, one the user is paying, one the mint has paid but not yet minted, and one whose
 * proofs exist are four different things for the user and four differently-recoverable
 * situations. They are never collapsed into a boolean, and `depositStatus` below is only a
 * compatibility projection of this field for callers that still switch on the older vocabulary.
 */
export type CashuDepositPhase =
	| 'idle' // no session
	| 'requested' // startDeposit began; a mint quote is being created
	| 'waiting_payment' // the invoice is shown and the mint has not seen a payment
	| 'paid_unissued' // the mint reports the quote paid; redemption is still in flight
	| 'unconfirmed' // our confirmation window ran out; the outcome is unknown, not failed
	| 'issued' // the proofs exist — the only success
	| 'expired' // the quote's own window closed unpaid
	| 'failed' // the flow failed
	| 'cancelled' // the session was abandoned

/**
 * The compatibility projection of {@link CashuDepositPhase} that the deposit UI and the auction
 * funding hook still switch on. Derived from the phase at every transition so the two can never
 * disagree; written by the session, never read as an authority.
 */
export type CashuDepositStatus = 'idle' | 'pending' | 'awaiting_confirmation_retry' | 'success' | 'error'

/** The projection used at each phase boundary. `depositStatus` is `depositStatusForPhase(phase)`. */
export const depositStatusForPhase = (phase: CashuDepositPhase): CashuDepositStatus => {
	switch (phase) {
		case 'idle':
		case 'cancelled':
			return 'idle'
		case 'requested':
		case 'waiting_payment':
		case 'paid_unissued':
			return 'pending'
		case 'unconfirmed':
			return 'awaiting_confirmation_retry'
		case 'issued':
			return 'success'
		case 'expired':
		case 'failed':
			return 'error'
	}
}

export interface CashuDepositOptions {
	/** When true, the deposit request carries a bounded safety buffer for mint + Lightning fees. */
	includeFeePadding?: boolean
}

export interface CashuDepositQuoteEstimate {
	requiredBidFundingAmount: number
	totalDepositAmount: number
	mintFeePaddingAmount: number
	lightningFeePaddingAmount: number
	usedFallbackEstimate: boolean
	feeSource: 'quote' | 'fallback'
	mintFeeSource: 'quote' | 'fallback'
	lightningFeeSource: 'quote' | 'fallback'
}

export interface CashuState {
	manager: Manager | null
	/**
	 * The wallet object the auction rails spend through: coco's proof repository behind the
	 * synchronous proof read the rails are written against (`@/lib/wallet/cashuWalletSource`).
	 * Implementation detail — containers must not read it. It is the SAME source the rails get,
	 * so there is no second place a proof can live.
	 */
	walletSource: CashuWalletSource | null
	status: 'idle' | 'initializing' | 'ready' | 'error'
	error: string | null
	balances: Record<string, number>
	totalBalance: number
	/**
	 * The mint list coco holds for this wallet. It is read from coco's own
	 * repository (`manager.mint`), never from a relay-backed wallet event, so
	 * this field is a projection of coco's state and not a second authority.
	 */
	mints: string[]
	/**
	 * Why the wallet's first mint was not seeded, or a notice that it was seeded without full
	 * verification — `null` when nothing needed seeding or the seed landed cleanly. Set by
	 * {@link cashuActions.seedMintsIfEmpty} from the resolver's own refusal/notice, so a caller
	 * never has to re-derive why the mint list is empty. It is a flag, not a second mint authority.
	 */
	mintSeedError: string | null
	// Track pending send operations that have generated tokens
	pendingTokens: PendingToken[]
	/**
	 * The deposit session. The engine is coco's mint quote (`@/lib/wallet/depositQuote`); these
	 * fields are the session and its state around it, moved here off the NIP-60 store.
	 */
	depositPhase: CashuDepositPhase
	/** Compatibility projection of `depositPhase`; see {@link depositStatusForPhase}. */
	depositStatus: CashuDepositStatus
	depositInvoice: string | null
	activeDeposit: CocoDepositQuote | null
	/**
	 * The mint side of a deposit: the client that creates the invoice and reads the mint's own
	 * state of the quote. The wallet's watch cannot see every payment (see
	 * `@sdk/commerce/payments/wallet/depositQuote`), so the deposit observes the mint itself and
	 * hands a paid quote to the wallet. Set at init; `null` means no deposit can be started.
	 */
	depositMintQuotes: DepositMintQuoteClient | null
	/** The mint a deposit falls back to when the caller names none. */
	defaultMint: string | null
}

const initialState: CashuState = {
	manager: null,
	walletSource: null,
	status: 'idle',
	error: null,
	balances: {},
	totalBalance: 0,
	mints: [],
	mintSeedError: null,
	pendingTokens: [],
	depositPhase: 'idle',
	depositStatus: 'idle',
	depositInvoice: null,
	activeDeposit: null,
	depositMintQuotes: null,
	defaultMint: typeof localStorage !== 'undefined' ? localStorage.getItem(DEFAULT_MINT_KEY) : null,
}

export const createCashuStore = (getPubkey: () => string | null, options: CashuStoreOptions = {}) => {
	const cashuState: StateStore<CashuState> = createStateStore<CashuState>({ initial: initialState })

	function generateId(): string {
		return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
	}

	/**
	 * Read the wallet's pending-token list, draining the retired store's key on first read.
	 *
	 * The retired relay-wallet store kept its own list under {@link LEGACY_PENDING_TOKENS_KEY}; a
	 * device that already used it holds locked bid legs and unclaimed sends there. The two lists are
	 * one list from here on — merged by token id so a record present in both is taken once, written
	 * under this store's key, and the retired key dropped. Without the drop a later read could
	 * resurrect a token this list has already forgotten, and a pending token that has been
	 * deliberately removed must stay removed.
	 */
	const loadPendingTokens = (): PendingToken[] => {
		// The signed-in identity, read once here (the store is the assembly) and passed as a
		// parameter into the scoped storage rather than resolved inside it.
		const pubkey = getPubkey()
		const current = loadUserData<PendingToken[]>(PENDING_TOKENS_KEY, [], pubkey)
		const legacy = loadUserData<PendingToken[]>(LEGACY_PENDING_TOKENS_KEY, [], pubkey)
		if (!legacy.length) return current

		const byId = new Map<string, PendingToken>()
		for (const token of legacy) byId.set(token.id, token)
		for (const token of current) byId.set(token.id, token)
		const merged = Array.from(byId.values())

		saveUserData(PENDING_TOKENS_KEY, merged, pubkey)
		removeUserData(LEGACY_PENDING_TOKENS_KEY, pubkey)
		console.log('[cashu] Merged pending tokens from the retired storage key:', legacy.length)
		return merged
	}

	const savePendingTokens = (tokens: PendingToken[], options?: SaveUserDataOptions): void =>
		saveUserData(PENDING_TOKENS_KEY, tokens, getPubkey(), options)

	/**
	 * Get or generate a seed for the wallet.
	 * The seed is stored in localStorage and used for deterministic key derivation.
	 */
	async function getOrCreateSeed(): Promise<Uint8Array> {
		const pubkey = getPubkey()
		if (!pubkey) {
			throw new Error('User not authenticated')
		}

		// Use a user-specific key
		const seedKey = `${CASHU_SEED_KEY}_${pubkey}`
		let seedHex = localStorage.getItem(seedKey)

		if (!seedHex) {
			// Generate a new 64-byte seed
			const seed = new Uint8Array(64)
			crypto.getRandomValues(seed)
			seedHex = Array.from(seed)
				.map((b) => b.toString(16).padStart(2, '0'))
				.join('')
			localStorage.setItem(seedKey, seedHex)
			console.log('[cashu] Generated new wallet seed')
		}

		// Convert hex string back to Uint8Array
		const bytes = new Uint8Array(seedHex.length / 2)
		for (let i = 0; i < bytes.length; i++) {
			bytes[i] = parseInt(seedHex.slice(i * 2, i * 2 + 2), 16)
		}
		return bytes
	}

	/**
	 * Watch a started deposit and, when the confirmation window runs out, land the session in the
	 * `unconfirmed` phase — the outcome is unknown, never failed, because a payment may still be in
	 * flight (AGENTS.md: wallet acknowledgement is not settlement). Identity-guarded against the
	 * active deposit so a stale session's timeout cannot overwrite a newer one.
	 */
	const monitorDepositConfirmation = (deposit: CocoDepositQuote, timeoutMs = CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS): void => {
		void waitForDepositConfirmation(deposit, timeoutMs).catch((error) => {
			const state = cashuState.get()
			if (state.activeDeposit !== deposit || state.depositStatus !== 'pending') return
			if (!isDepositConfirmationTimeoutError(error, timeoutMs)) return

			setDepositPhase('unconfirmed', {
				error: 'Payment confirmation timed out. Retry confirmation to check the mint again.',
			})
		})
	}

	/** Move the deposit session to a phase, keeping `depositStatus` the projection of it. */
	const setDepositPhase = (
		phase: CashuDepositPhase,
		extra: Partial<Pick<CashuState, 'error' | 'activeDeposit' | 'depositInvoice'>> = {},
	): void => {
		cashuState.set((s) => ({
			...s,
			depositPhase: phase,
			depositStatus: depositStatusForPhase(phase),
			...extra,
		}))
	}

	/** One start of the coco manager; `initialize` shares it with every concurrent caller. */
	let initializing: Promise<void> | null = null
	const initializeOnce = async (): Promise<void> => {
		const pubkey = getPubkey()
		if (!pubkey) {
			console.warn('[cashu] Cannot initialize without authenticated user')
			return
		}

		cashuState.set((s) => ({
			...s,
			status: 'initializing',
			error: null,
		}))

		try {
			console.log('[cashu] Initializing coco manager...')

			// Create IndexedDB repositories with user-specific database name
			const [{ Manager }, { IndexedDbRepositories }, { startCocoManager }] = await Promise.all([
				loadCoco(),
				import('@cashu/coco-indexeddb'),
				import('./cocoStart'),
			])
			const repos = new IndexedDbRepositories({
				name: `cashu_wallet_${pubkey.slice(0, 8)}`,
			})

			const seed = await getOrCreateSeed()

			// Initialize coco with watchers enabled. coco 2.0 renamed the mint-side pair:
			// the quote watcher and processor are now the mint *operation* watcher and
			// processor. The deposit path still rides coco's quote state (see the deposit
			// manager adapter below), and the mint operation processor auto-claims paid
			// quotes, so its default 3000ms cadence is kept explicit here.
			// The start-up recovery runs in the background so the wallet opens without waiting for
			// every pending bid escrow to be re-checked at the mint (ADR-0074).
			const { manager } = await startCocoManager(Manager, {
				repo: repos,
				seedGetter: async () => seed,
				watchers: {
					mintOperationWatcher: { watchExistingPendingOnStart: true },
					proofStateWatcher: {},
				},
				processors: {
					mintOperationProcessor: { processIntervalMs: 3000 },
				},
			})

			console.log('[cashu] Coco manager initialized')

			// The wallet object the rails spend through: coco's proof repository behind the
			// synchronous proof read they are written against. Built here, from the same
			// repositories the manager was initialised with, so there is exactly one proof
			// store and one mint list behind it.
			const walletSource = createCocoWalletSource({
				getMints: () => cashuState.get().mints,
				proofs: {
					saveProofs: (mintUrl, proofs) =>
						repos.proofRepository.saveProofs(mintUrl, proofs as Parameters<typeof repos.proofRepository.saveProofs>[1]),
					getReadyProofs: (mintUrl) => repos.proofRepository.getReadyProofs(mintUrl),
					deleteProofs: (mintUrl, secrets) => repos.proofRepository.deleteProofs(mintUrl, secrets),
				},
			})

			// Subscribe to balance updates
			manager.on('proofs:saved', async () => {
				await cashuActions.refreshBalances()
			})
			manager.on('proofs:state-changed', async () => {
				await cashuActions.refreshBalances()
			})
			manager.on('proofs:deleted', async () => {
				await cashuActions.refreshBalances()
			})

			// Load pending tokens from localStorage
			const pendingTokens = loadPendingTokens()
			const { createCashuMintQuoteClient } = await import('../wallet/depositMintQuoteClient')

			cashuState.set((s) => ({
				...s,
				manager,
				walletSource,
				// The deposit's own read of the mint. It is built here, with the manager, because a
				// deposit cannot be started without both.
				depositMintQuotes: createCashuMintQuoteClient(),
				status: 'ready',
				pendingTokens,
			}))

			// Initial balance fetch
			await cashuActions.refreshBalances()

			// Load the mint list coco itself holds
			await cashuActions.syncMints()

			// A fresh identity holds no mint, so nothing can be deposited and the deposit form
			// has nothing to offer. Register the chain's mint before the wallet is used.
			await cashuActions.seedMintsIfEmpty()
		} catch (err) {
			console.error('[cashu] Failed to initialize:', err)
			cashuState.set((s) => ({
				...s,
				status: 'error',
				error: err instanceof Error ? err.message : 'Failed to initialize wallet',
			}))
		}
	}

	const cashuActions = {
		/**
		 * Initialize the coco manager with IndexedDB persistence
		 */
		initialize: async (): Promise<void> => {
			const state = cashuState.get()
			if (state.status === 'ready') return
			// A second caller while the first is still starting the manager waits for that same
			// start (ADR-0070). Returning at once, as before, let `startDeposit` read a missing
			// manager and give up silently, which left the bid deposit dialog spinning.
			if (initializing) return initializing
			initializing = initializeOnce().finally(() => {
				initializing = null
			})
			return initializing
		},

		/**
		 * Read the wallet's mint list from coco and keep the store's projection of
		 * it current.
		 *
		 * coco is the authority: the mints it has persisted are the wallet's mints,
		 * and every one of them is trusted, exactly as the wallet treated the mints
		 * it previously copied across from the relay-backed wallet event. This is
		 * the only place the mint list is read, so there is no second source that
		 * could disagree with what the wallet will actually spend from.
		 */
		syncMints: async (): Promise<void> => {
			const manager = cashuState.get().manager
			if (!manager) return

			try {
				const knownMints = await manager.mint.getAllMints()

				for (const mint of knownMints) {
					if (mint.trusted) continue
					try {
						await manager.mint.trustMint(mint.mintUrl)
					} catch (err) {
						console.error('[cashu] Failed to trust mint:', mint.mintUrl, err)
					}
				}

				cashuActions.setMints(knownMints.map((mint) => mint.mintUrl))

				// The mirror reads coco per mint, so it can only be filled once the mint list is
				// known. Nothing else refreshes it from the repository.
				await cashuState.get().walletSource?.hydrate()
			} catch (err) {
				console.error('[cashu] Failed to read mints from coco:', err)
			}
		},

		/**
		 * Register the chain's mint when coco holds none.
		 *
		 * `syncMints` is the only writer of the mint list, and a fresh identity legitimately holds
		 * no mint — so without this the wallet can never deposit and the deposit form offers
		 * nothing. The mint is **not** chosen here: the assembly supplies
		 * {@link CashuStoreOptions.resolveMintSeed}, which derives the chain's mint from the
		 * anchored terms, stands the instance's configured browser-reachable origin in for a
		 * loopback URL, and verifies the mint serves the chain's keyset.
		 *
		 * A refusal registers nothing and is recorded in `mintSeedError` by its name, because
		 * seeding a mint that is not the chain's would lock deposited funds to the wrong escrow.
		 * A success that could not be fully verified carries the resolver's notice in the same
		 * field, so a qualified seed is never silent.
		 */
		seedMintsIfEmpty: async (): Promise<void> => {
			const state = cashuState.get()
			const manager = state.manager
			if (!manager || state.mints.length > 0) return

			const resolveMintSeed = options.resolveMintSeed
			if (!resolveMintSeed) return

			let result: ChainMintResolution
			try {
				result = await resolveMintSeed()
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				console.error('[cashu] Mint seed resolution failed:', message)
				cashuState.set((s) => ({ ...s, mintSeedError: `chain.mint.resolution-failed: ${message}` }))
				return
			}

			if (!result.ok) {
				console.error(`[cashu] Mint seed refused (${result.refusal}):`, result.message)
				cashuState.set((s) => ({ ...s, mintSeedError: `${result.refusal}: ${result.message}` }))
				return
			}

			try {
				await manager.mint.addMint(result.mintUrl, { trusted: true })
				cashuState.set((s) => ({ ...s, mintSeedError: result.notice ?? null }))
				console.log('[cashu] Seeded wallet mint:', result.mintUrl, result.keysetId, result.notice ?? '')
				await cashuActions.syncMints()
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				console.error('[cashu] Failed to register the seeded mint:', result.mintUrl, message)
				cashuState.set((s) => ({ ...s, mintSeedError: `chain.mint.register-failed: ${message}` }))
			}
		},

		/**
		 * Publish a mint list onto the store. Only `syncMints` should call this —
		 * the list it publishes comes from coco, so a caller that writes a list
		 * from anywhere else would reintroduce a second authority.
		 */
		setMints: (mints: string[]): void => {
			cashuState.set((s) => ({
				...s,
				mints,
			}))
		},

		/**
		 * Add a mint to coco
		 */
		addMint: async (mintUrl: string): Promise<void> => {
			const manager = cashuState.get().manager
			if (!manager) {
				throw new Error('Wallet not initialized')
			}

			try {
				await manager.mint.addMint(mintUrl, { trusted: true })
				console.log('[cashu] Mint added:', mintUrl)
			} catch (err) {
				console.error('[cashu] Failed to add mint:', err)
				throw err
			}

			await cashuActions.syncMints()
		},

		// There is deliberately no `removeMint` here. coco's public mint API on this pin
		// (`MintApi`) exposes `trustMint` / `untrustMint` but no delete: `deleteMint` lives on the
		// internal `MintRepository` / `MintService` and is not reachable through `manager.mint`.
		// And `syncMints` re-trusts every mint coco holds (see walletMintAuthority.test.ts), so
		// untrusting one is undone at the next sync. A control wired to either would appear to
		// work and quietly resurrect the mint, so the wallet UI has no remove-mint affordance
		// until the coco 2.0 upgrade, where the mint API is the right place to revisit it.

		/**
		 * Refresh balances from coco
		 */
		refreshBalances: async (): Promise<void> => {
			const manager = cashuState.get().manager
			if (!manager) return

			try {
				// coco 2.0 reports a per-mint snapshot (spendable / reserved / total). The
				// store's `balances` is the *spendable* amount per mint — reserved proofs are
				// not available to spend — and `totalBalance` is their sum.
				const balances = await manager.wallet.balances.byMint()
				const spendableByMint: Record<string, number> = {}
				let total = 0

				for (const [mintUrl, snapshot] of Object.entries(balances)) {
					const spendable = snapshot.spendable.toNumber()
					spendableByMint[mintUrl] = spendable
					total += spendable
				}

				cashuState.set((s) => ({
					...s,
					balances: spendableByMint,
					totalBalance: total,
				}))

				// Every proof event lands here, so this is where the rails' synchronous proof mirror
				// is re-read from coco. coco stays the authority; the mirror only answers a question
				// the rails ask synchronously.
				await cashuState.get().walletSource?.hydrate()

				console.log('[cashu] Balances updated:', { balances: spendableByMint, total })
			} catch (err) {
				console.error('[cashu] Failed to refresh balances:', err)
			}
		},

		/**
		 * Send eCash - generates a token
		 * The token is persisted to localStorage so it can be recovered if the app crashes
		 */
		send: async (mintUrl: string, amount: number): Promise<string> => {
			const manager = cashuState.get().manager
			if (!manager) {
				throw new Error('Wallet not initialized')
			}

			// Ensure mint is added and trusted
			try {
				await manager.mint.addMint(mintUrl, { trusted: true })
			} catch {
				// Mint might already exist
			}

			console.log('[cashu] Sending:', { mintUrl, amount })

			// Generate the token. coco 2.0 splits a send into `prepare` (which reserves the
			// inputs and reports the fee) and `execute` (which spends them and returns the
			// outgoing token), so the token the wallet hands out is the executed operation's.
			const prepared = await manager.ops.send.prepare({ mintUrl, amount })
			const { token } = await manager.ops.send.execute(prepared)
			const { getEncodedToken, sumAmounts } = await loadCoco()
			const tokenString = getEncodedToken(token)

			// Store as pending token BEFORE returning
			// This ensures the token is saved even if the user closes the modal
			const pendingToken: PendingToken = {
				id: generateId(),
				token: tokenString,
				amount: sumAmounts(token.proofs.map((proof) => proof.amount)).toNumber(),
				mintUrl: token.mint,
				createdAt: Date.now(),
				status: 'pending',
			}

			const pendingTokens = [...cashuState.get().pendingTokens, pendingToken]
			savePendingTokens(pendingTokens)

			cashuState.set((s) => ({
				...s,
				pendingTokens,
			}))

			console.log('[cashu] Token generated and saved:', tokenString.slice(0, 50))

			// Refresh balances
			await cashuActions.refreshBalances()

			return tokenString
		},

		/**
		 * Reclaim a pending token (if recipient hasn't claimed it yet)
		 * This receives the token back into our wallet
		 */
		reclaimToken: async (tokenId: string): Promise<boolean> => {
			const manager = cashuState.get().manager
			if (!manager) {
				throw new Error('Wallet not initialized')
			}

			const pendingToken = cashuState.get().pendingTokens.find((t) => t.id === tokenId)
			if (!pendingToken) {
				throw new Error('Pending token not found')
			}

			console.log('[cashu] Attempting to reclaim token:', tokenId)

			try {
				// Try to receive the token back
				await manager.wallet.receive(pendingToken.token)

				// Update status to reclaimed
				const pendingTokens = cashuState.get().pendingTokens.map((t) => (t.id === tokenId ? { ...t, status: 'reclaimed' as const } : t))
				savePendingTokens(pendingTokens)

				cashuState.set((s) => ({
					...s,
					pendingTokens,
				}))

				// Refresh balances
				await cashuActions.refreshBalances()

				console.log('[cashu] Token reclaimed successfully')
				return true
			} catch (err) {
				// Token was already claimed by recipient
				console.log('[cashu] Token already claimed:', err)

				// Mark as claimed
				const pendingTokens = cashuState.get().pendingTokens.map((t) => (t.id === tokenId ? { ...t, status: 'claimed' as const } : t))
				savePendingTokens(pendingTokens)

				cashuState.set((s) => ({
					...s,
					pendingTokens,
				}))

				return false
			}
		},

		/**
		 * Remove a pending token from the list (after user confirms)
		 */
		removePendingToken: (tokenId: string): void => {
			const pendingTokens = cashuState.get().pendingTokens.filter((t) => t.id !== tokenId)
			savePendingTokens(pendingTokens)

			cashuState.set((s) => ({
				...s,
				pendingTokens,
			}))
		},

		/**
		 * Publish the pending-token list this store now owns.
		 *
		 * The auction rails read and write this same list through their hosts, so the store exposes
		 * the write rather than keeping a second copy: `strict` carries the lock's fail-closed
		 * durable-observation write (see `@/lib/wallet/storage`), and the default keeps the
		 * historical swallow-on-failure behaviour for cosmetic writes.
		 */
		setPendingTokens: (tokens: PendingToken[], options?: SaveUserDataOptions): void => {
			savePendingTokens(tokens, options)
			cashuState.set((s) => ({ ...s, pendingTokens: tokens }))
		},

		/** Re-read the pending-token list from storage (draining the retired key on first read). */
		loadPendingTokens: (): void => {
			cashuState.set((s) => ({ ...s, pendingTokens: loadPendingTokens() }))
		},

		/**
		 * Set the default mint a deposit falls back to when the caller names none.
		 */
		setDefaultMint: (mintUrl: string | null): void => {
			if (mintUrl) {
				localStorage.setItem(DEFAULT_MINT_KEY, mintUrl)
			} else {
				localStorage.removeItem(DEFAULT_MINT_KEY)
			}
			cashuState.set((s) => ({ ...s, defaultMint: mintUrl }))
		},

		/**
		 * Receive an eCash token
		 */
		receive: async (token: string): Promise<void> => {
			const manager = cashuState.get().manager
			if (!manager) {
				throw new Error('Wallet not initialized')
			}

			console.log('[cashu] Receiving token...')
			await manager.wallet.receive(token)
			await cashuActions.refreshBalances()
			console.log('[cashu] Token received')
		},

		/**
		 * Melt (withdraw to Lightning)
		 */
		melt: async (mintUrl: string, invoice: string) => {
			const manager = cashuState.get().manager
			if (!manager) {
				throw new Error('Wallet not initialized')
			}

			// Ensure mint is added
			try {
				await manager.mint.addMint(mintUrl, { trusted: true })
			} catch {
				// Mint might already exist
			}

			console.log('[cashu] Creating melt quote:', { mintUrl, invoice: invoice.slice(0, 50) })

			// coco 2.0 separates the melt into a durable quote and an operation: create the
			// quote from the invoice, then prepare and execute the melt operation against it.
			const quote = await manager.quotes.melt.create({ mintUrl, method: 'bolt11', methodData: { invoice } })
			console.log('[cashu] Melt quote created:', quote)

			const prepared = await manager.ops.melt.prepare({
				quote: { mintUrl, quoteId: quote.quoteId, method: 'bolt11' },
			})
			await manager.ops.melt.execute(prepared)
			console.log('[cashu] Melt paid successfully')

			await cashuActions.refreshBalances()
			return quote
		},

		/**
		 * Start a Lightning deposit (mint ecash) on coco's mint quote.
		 *
		 * The engine is coco's (`createCocoDepositQuote`); this action owns the session around it —
		 * the invoice, the quote identity, the listeners and the lifecycle phase. The phase moves
		 * requested → waiting_payment → issued/expired/failed, and a phase is never collapsed with
		 * another: `depositStatus` is only the projection the UI still switches on.
		 *
		 * @param amount Amount in sats to deposit
		 * @param mint Optional mint URL (uses `defaultMint`, then nothing, when omitted)
		 */
		startDeposit: async (amount: number, mint?: string, options?: CashuDepositOptions): Promise<string | null> => {
			const state = cashuState.get()

			// The deposit engine is coco's mint quote, so coco must be up before a quote exists.
			// Initializing is idempotent, so it is done here rather than assumed to have happened on
			// some earlier screen; without a manager there is nothing to deposit into.
			// Every step before the invoice is bounded too (ADR-0070): a wallet that never finishes
			// starting, or a mint that never answers, ends in a visible failure the user can retry,
			// never in a dialog that waits for ever.
			if (!state.manager) {
				try {
					await withTimeout(cashuActions.initialize(), CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS, 'wallet start')
				} catch {
					// Reported below as a missing manager.
				}
			}
			const cashuManager = cashuState.get().manager
			const depositMintQuotes = cashuState.get().depositMintQuotes
			if (!cashuManager || !depositMintQuotes) {
				console.warn('[cashu] Cannot deposit without a coco manager and a mint quote client')
				setDepositPhase('failed', { error: 'Your wallet did not start. Please try again.', activeDeposit: null, depositInvoice: null })
				return null
			}

			const requestedAmount = Math.ceil(amount)
			if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
				setDepositPhase('failed', { error: 'Deposit amount must be a positive integer.' })
				return null
			}

			const targetMint = mint ? normalizeMintUrl(mint) : state.defaultMint ? normalizeMintUrl(state.defaultMint) : null
			if (!targetMint) {
				setDepositPhase('failed', { error: 'No mint specified. Please select a default mint first.' })
				return null
			}

			// Ensure coco knows the target mint. Best effort: a mint coco already holds is not an
			// error, and a fake manager without a mint API must not turn the deposit into a failure.
			try {
				await withTimeout(cashuManager.mint.addMint(targetMint, { trusted: true }), CASHU_DEPOSIT_MINT_ADD_TIMEOUT_MS, 'mint add')
			} catch {
				// Mint already known (or unavailable on this manager) — the quote call will surface
				// a real problem.
			}

			try {
				setDepositPhase('requested', { error: null })

				let depositAmount = requestedAmount
				if (options?.includeFeePadding) {
					// #4: Fallback-only fee design — we do NOT call the mint quote API here to
					// estimate fees. Instead, a conservative static padding (0.5%, min 5, max 100)
					// via getAuctionDepositFeePadding(). This avoids creating an abandoned mint quote
					// just for estimation. The actual Lightning fee is whatever the mint embeds in
					// the invoice returned by deposit.start(); validateAuctionDepositInvoiceQuote()
					// then checks it is within acceptable caps before we show it.
					// estimateDepositQuote() exposes the same fallback logic without side effects.
					depositAmount = requestedAmount + getAuctionDepositFeePadding(requestedAmount)
				}

				const deposit = createCocoDepositQuote({
					manager: toCocoDepositManager(cashuManager, depositMintQuotes),
					mintUrl: targetMint,
					amount: depositAmount,
				})
				// #3: Wrap deposit.start() in a 15s timeout so a hung mint quote request doesn't
				// leave the user staring at a spinner indefinitely.
				const invoice = await withTimeout(deposit.start(), CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS, 'deposit invoice creation')

				if (invoice) {
					const invoiceAmountSats = extractInvoiceAmountSats(invoice)
					if (invoiceAmountSats == null) {
						throw new Error('Mint returned an invoice without a parseable amount. Please retry with a different mint.')
					}
					validateAuctionDepositInvoiceQuote({
						requestedAmount,
						depositAmount,
						invoiceAmountSats,
						mintUrl: targetMint,
					})
				}

				setDepositPhase('waiting_payment', { activeDeposit: deposit, depositInvoice: invoice ?? null })

				// Listen for deposit completion. Both listeners are identity-guarded
				// (`activeDeposit === deposit`): a stale listener from an earlier deposit session must
				// never overwrite a newer session's status (review #1235, blocker 3).
				deposit.on('success', () => {
					if (cashuState.get().activeDeposit !== deposit) return
					setDepositPhase('issued', { activeDeposit: null, depositInvoice: null })
					void cashuActions.refreshBalances()
				})

				deposit.on('error', (err?: Error) => {
					if (cashuState.get().activeDeposit !== deposit) return
					console.error('[cashu] Deposit error:', err)
					const message = err instanceof Error ? err.message : 'The deposit failed.'
					// A quote the mint let expire unpaid is its own outcome, distinct from a failure.
					const phase: CashuDepositPhase = message.includes('expired before payment reached the mint') ? 'expired' : 'failed'
					setDepositPhase(phase, { error: message, activeDeposit: null, depositInvoice: null })
				})

				// The engine's state channel. `PAID` (the payment landed, redemption still in flight)
				// is its own phase — distinct from waiting for a payment and from issued, and the
				// reason the phase union is not collapsed into a boolean.
				deposit.on('state', (state) => {
					if (cashuState.get().activeDeposit !== deposit) return
					if (state === 'PAID') setDepositPhase('paid_unissued')
				})

				monitorDepositConfirmation(deposit)

				return invoice ?? null
			} catch (err) {
				console.error('[cashu] Failed to start deposit:', err)
				setDepositPhase('failed', {
					error: err instanceof Error ? err.message : 'Failed to start deposit',
					activeDeposit: null,
					depositInvoice: null,
				})
				return null
			}
		},

		/**
		 * Re-enter the wait after a confirmation timeout — the `unconfirmed` phase is recoverable,
		 * so the SAME quote is checked again rather than a fresh funding session being created.
		 */
		retryDepositConfirmation: (): void => {
			const { activeDeposit, depositStatus } = cashuState.get()
			if (!activeDeposit || depositStatus !== 'awaiting_confirmation_retry') return

			setDepositPhase('waiting_payment', { error: null })

			monitorDepositConfirmation(activeDeposit)
			void activeDeposit.check(CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS).catch((error) => {
				console.error('[cashu] Deposit confirmation retry failed:', error)
			})
		},

		/**
		 * Manual "check now" for a "Confirm" button — unlike `retryDepositConfirmation`, this isn't
		 * gated behind the confirmation timeout, so it works while a deposit is still awaiting
		 * payment. Reuses the success/error listeners `startDeposit` already attached to
		 * `activeDeposit`, so a payment found here still transitions the session normally.
		 */
		checkDepositNow: async (): Promise<void> => {
			const { activeDeposit, depositStatus } = cashuState.get()
			if (!activeDeposit || (depositStatus !== 'pending' && depositStatus !== 'awaiting_confirmation_retry')) return

			if (depositStatus === 'awaiting_confirmation_retry') {
				cashuActions.retryDepositConfirmation()
				return
			}

			try {
				await activeDeposit.check(CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS)
			} catch (error) {
				console.error('[cashu] Manual deposit check failed:', error)
			}
		},

		/**
		 * Pre-flight deposit estimate on the bounded fallback buffer. Never calls mint quote APIs
		 * (which would consume rate-limit budget for an estimate), so both fee components use the
		 * same static buffer; over-estimating is the safe direction.
		 */
		estimateDepositQuote: async (amount: number, mintUrl: string): Promise<CashuDepositQuoteEstimate> => {
			const requiredBidFundingAmount = Math.ceil(amount)
			const targetMint = normalizeMintUrl(mintUrl)
			if (!Number.isFinite(requiredBidFundingAmount) || requiredBidFundingAmount <= 0) {
				throw new Error('Deposit quote amount must be a positive integer')
			}
			if (!targetMint) {
				throw new Error('Mint URL is required for deposit quote estimation')
			}

			const fallbackPaddingAmount = getAuctionDepositFeePadding(requiredBidFundingAmount)

			return buildDepositQuoteEstimate({
				requiredBidFundingAmount,
				mintFeePaddingAmount: fallbackPaddingAmount,
				lightningFeePaddingAmount: fallbackPaddingAmount,
				mintFeeSource: 'fallback',
				lightningFeeSource: 'fallback',
			})
		},

		/**
		 * Cancel an active deposit.
		 *
		 * Default: full clear of the deposit session — the phase goes `cancelled` (projected to
		 * `idle`), quote identity, invoice and error are all reset.
		 *
		 * `{ preserveRecovery: true }`: the deposit UI is being closed while the payment outcome is
		 * paid-or-uncertain (a waiting or unconfirmed phase). Release the UI but KEEP the deposit /
		 * quote identity so `retryDepositConfirmation()` and `checkDepositNow()` can still reconcile
		 * the SAME Lightning payment without a fresh funding session (review #1235, blocker 3); only
		 * the transient error display is reset. Terminal (issued / failed / expired) and idle
		 * sessions have no recoverable quote to preserve, so they fall through to the full clear.
		 */
		cancelDeposit: (options?: { preserveRecovery?: boolean }): void => {
			const preserveRecovery = options?.preserveRecovery ?? false
			const current = cashuState.get()
			// Preserve only a session that still has a payment to reconcile; terminal and idle
			// sessions have no quote left to keep.
			const recoverable = current.depositStatus === 'pending' || current.depositStatus === 'awaiting_confirmation_retry'
			const preserve = preserveRecovery && current.activeDeposit !== null && recoverable

			cashuState.set((s) => {
				if (preserve) {
					// Keep activeDeposit / depositInvoice / depositStatus — the reconciliation handle
					// for the SAME Lightning payment.
					return { ...s, error: null }
				}
				return {
					...s,
					depositPhase: 'cancelled',
					depositStatus: depositStatusForPhase('cancelled'),
					activeDeposit: null,
					depositInvoice: null,
					error: null,
				}
			})

			// A fully cleared session has no reconciliation left, so its engine goes with it: the
			// deposit reads the mint while it is open, and nothing else would stop that read.
			if (!preserve) current.activeDeposit?.dispose()
		},

		/**
		 * Clear a completed deposit result from the UI. Intentionally separate from cancelDeposit():
		 * cancelDeposit() abandons an active pending deposit, while this only clears a terminal
		 * issued/failed UI state after the mint has already resolved the deposit.
		 */
		clearDepositResult: (): void => {
			const { depositStatus } = cashuState.get()
			if (depositStatus !== 'success' && depositStatus !== 'error') return

			cashuState.set((s) => ({
				...s,
				depositPhase: 'idle',
				depositStatus: depositStatusForPhase('idle'),
				activeDeposit: null,
				depositInvoice: null,
				error: null,
			}))
		},

		/**
		 * Get the wallet's mint list. It is coco's own list, projected into state by
		 * `syncMints`, so a caller reads what the wallet will actually spend from.
		 */
		getMints: (): string[] => {
			return cashuState.get().mints
		},

		/**
		 * Reset the store
		 */
		reset: async (): Promise<void> => {
			const manager = cashuState.get().manager
			if (manager) {
				await manager.dispose()
			}
			cashuState.set(() => initialState)
		},
	}

	return { cashuState, cashuActions }
}

// ============================================================================
// The deposit session — a coco mint quote and the state around it
// ============================================================================

const normalizeMintUrl = (mintUrl: string): string => mintUrl.trim().replace(/\/$/, '')

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}

/**
 * Bounded safety buffer for an auction funding deposit: 0.5% of the requested deposit, rounded
 * up, min 5 sats, max 100 sats. Used only when the mint quote provides no fee component; it is
 * not a fee reported by the mint.
 */
export const getAuctionDepositFeePadding = (depositAmount: number): number =>
	Math.min(
		Math.max(Math.ceil(depositAmount * AUCTION_DEPOSIT_PADDING_RATE), AUCTION_DEPOSIT_MIN_PADDING_SATS),
		AUCTION_DEPOSIT_MAX_PADDING_SATS,
	)

export const getAuctionDepositMaxMintQuoteFeeSats = (requestedAmount: number): number => {
	const relativeCap = Math.ceil(requestedAmount * AUCTION_MINT_QUOTE_FEE_RELATIVE_CAP_RATE)
	return Math.min(AUCTION_MINT_QUOTE_FEE_ABSOLUTE_CAP_SATS, Math.max(AUCTION_MINT_QUOTE_FEE_MIN_CAP_SATS, relativeCap))
}

const extractInvoiceAmountSats = (invoice: string): number | null => {
	const normalizedInvoice = invoice.trim().replace(/^lightning:/i, '')
	if (!normalizedInvoice) return null

	try {
		const decoded = decodeBolt11(normalizedInvoice)
		const amountMillisatsRaw = decoded.sections.find((section) => section.name === 'amount')?.value
		if (amountMillisatsRaw == null) return null

		const amountMillisats =
			typeof amountMillisatsRaw === 'number'
				? amountMillisatsRaw
				: Number.parseInt(typeof amountMillisatsRaw === 'string' ? amountMillisatsRaw : String(amountMillisatsRaw), 10)

		if (!Number.isFinite(amountMillisats) || amountMillisats <= 0) return null
		return Math.ceil(amountMillisats / 1000)
	} catch {
		return null
	}
}

export const validateAuctionDepositInvoiceQuote = (params: {
	requestedAmount: number
	depositAmount: number
	invoiceAmountSats: number
	mintUrl: string
}): void => {
	const { requestedAmount, depositAmount, invoiceAmountSats, mintUrl } = params
	if (!Number.isFinite(invoiceAmountSats) || invoiceAmountSats <= 0) {
		throw new Error('Mint returned an invalid Lightning invoice amount. Please retry with a different mint.')
	}

	if (invoiceAmountSats < depositAmount) {
		throw new Error(
			`Mint ${getMintHostname(mintUrl)} returned an invoice below the requested deposit amount. Please retry with a different mint.`,
		)
	}

	const quoteFeeSats = invoiceAmountSats - depositAmount
	const maxAllowedQuoteFeeSats = getAuctionDepositMaxMintQuoteFeeSats(requestedAmount)
	if (quoteFeeSats > maxAllowedQuoteFeeSats) {
		throw new Error(
			`Mint ${getMintHostname(mintUrl)} returned an unusually high Lightning fee quote (${quoteFeeSats} sats on a ${requestedAmount} sat deposit). ` +
				`Maximum allowed is ${maxAllowedQuoteFeeSats} sats. Please choose another mint.`,
		)
	}
}

const computePaddedDepositAmount = (
	requiredBidFundingAmount: number,
	mintFeePaddingAmount: number,
	lightningFeePaddingAmount: number,
): number => requiredBidFundingAmount + mintFeePaddingAmount + lightningFeePaddingAmount

const buildDepositQuoteEstimate = (params: {
	requiredBidFundingAmount: number
	mintFeePaddingAmount: number
	lightningFeePaddingAmount: number
	mintFeeSource: 'quote' | 'fallback'
	lightningFeeSource: 'quote' | 'fallback'
}): CashuDepositQuoteEstimate => {
	const { requiredBidFundingAmount, mintFeePaddingAmount, lightningFeePaddingAmount, mintFeeSource, lightningFeeSource } = params
	const usedFallbackEstimate = mintFeeSource === 'fallback' || lightningFeeSource === 'fallback'
	return {
		requiredBidFundingAmount,
		totalDepositAmount: computePaddedDepositAmount(requiredBidFundingAmount, mintFeePaddingAmount, lightningFeePaddingAmount),
		mintFeePaddingAmount,
		lightningFeePaddingAmount,
		usedFallbackEstimate,
		feeSource: usedFallbackEstimate ? 'fallback' : 'quote',
		mintFeeSource,
		lightningFeeSource,
	}
}

/**
 * Wait for a deposit's outcome. Resolves on success, rejects on an error event and rejects with
 * the shared confirmation-timeout message when the wait runs out — the message
 * `isDepositConfirmationTimeoutError` classifies, so a caller can tell "we ran out of patience"
 * (an unconfirmed outcome, not a failure) from a real failure.
 */
export const waitForDepositConfirmation = async (
	deposit: Pick<CocoDepositQuote, 'on'>,
	timeoutMs = CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS,
): Promise<void> =>
	withTimeout(
		new Promise<void>((resolve, reject) => {
			deposit.on('success', () => resolve())
			deposit.on('error', (error) => reject(new Error(typeof error === 'string' ? error : String(error))))
		}),
		timeoutMs,
		DEPOSIT_CONFIRMATION_TIMEOUT_LABEL,
	)

const isDepositConfirmationTimeoutError = (error: unknown, timeoutMs = CASHU_DEPOSIT_CONFIRMATION_TIMEOUT_MS): boolean =>
	error instanceof Error && error.message === getDepositConfirmationTimeoutMessage(timeoutMs)
