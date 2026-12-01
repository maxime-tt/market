/**
 * Start coco without waiting for its start-up recovery (ADR-0074).
 *
 * coco 2.0.0's `initializeCoco` awaits four recovery passes before it returns. Each one re-checks
 * every pending operation at the mint through a limiter hard-coded at 20 requests a minute, and
 * every bid escrow is a pending send, so a wallet with bid history took a minute or more to open.
 *
 * `startCocoManager` runs the same steps in the same order, returns the manager once the
 * watchers and processors are up, and runs the recovery passes in the background. coco's
 * per-operation locks keep recovery and new work apart, and new spends only select `ready`
 * proofs. Re-check this against `initializeCoco` on every coco upgrade.
 */
import type { Bolt11MintQuote, CocoConfig, Manager, MintQuote } from '@cashu/coco-core'

type ManagerClass = typeof Manager

export interface CocoStart {
	manager: Manager
	/** Resolves when every recovery pass has run. It never rejects; failures are logged. */
	recovery: Promise<void>
}

type RecoveryPass = readonly [name: string, run: (manager: Manager) => Promise<unknown>]

/** coco's own recovery order, from `initializeCoco`. */
const RECOVERY_PASSES: readonly RecoveryPass[] = [
	['send', (m) => m.ops.send.recovery.run()],
	['melt', (m) => m.ops.melt.recovery.run()],
	['payment-request receive', (m) => m.recoverPendingPaymentRequestReceiveAttempts()],
	['mint', (m) => m.recoverPendingMintOperations()],
]

const runRecovery = async (manager: Manager, log: Log): Promise<void> => {
	for (const [name, run] of RECOVERY_PASSES) {
		try {
			await run(manager)
		} catch (error) {
			// One failed pass must not stop the others. coco retries every pass at the next start.
			log(`[cashu] ${name} recovery failed`, error)
		}
	}
}

export async function startCocoManager(
	ManagerCtor: ManagerClass,
	config: CocoConfig,
	log: Log = (message, error) => console.warn(message, error),
	checkRemote: CheckRemoteQuote = checkRemoteWithCashuTs,
): Promise<CocoStart> {
	await config.repo.init()
	const manager = new ManagerCtor(
		config.repo,
		config.seedGetter,
		config.logger,
		config.webSocketFactory,
		config.plugins,
		config.watchers,
		config.processors,
		config.subscriptions,
		config.outputDataCreator,
	)
	await manager.initPlugins()
	await manager.reconcileLegacyMintQuotes()
	// Before the watchers load the pending quotes, so a settled one is never watched (ADR-0075).
	await withDeadline(settleIssuedQuotes(config.repo, checkRemote, log), SETTLE_DEADLINE_MS)

	const watchers = config.watchers
	if (!watchers?.mintOperationWatcher?.disabled) await manager.enableMintOperationWatcher(watchers?.mintOperationWatcher)
	if (!watchers?.proofStateWatcher?.disabled) await manager.enableProofStateWatcher(watchers?.proofStateWatcher)
	if (!watchers?.meltQuoteWatcher?.disabled) await manager.enableMeltQuoteWatcher(watchers?.meltQuoteWatcher)

	const processors = config.processors
	if (!processors?.mintOperationProcessor?.disabled) await manager.enableMintOperationProcessor(processors?.mintOperationProcessor)
	if (!processors?.meltSettlementProcessor?.disabled) await manager.enableMeltSettlementProcessor(processors?.meltSettlementProcessor)

	watchFinalizedMintOperations(manager, config.repo, checkRemote, log)
	return { manager, recovery: runRecovery(manager, log) }
}

type Log = (message: string, error: unknown) => void

/** The mint's own answer for one bolt11 quote: how much it has been paid and has issued. */
export type CheckRemoteQuote = (mintUrl: string, quoteId: string) => Promise<{ amountPaid: bigint; amountIssued: bigint }>

const checkRemoteWithCashuTs: CheckRemoteQuote = async (mintUrl, quoteId) => {
	const { Mint } = await import('@cashu/cashu-ts')
	const response = await new Mint(mintUrl).checkMintQuoteBolt11(quoteId)
	const amount = BigInt(String(response.amount ?? 0))
	const issued = response.state === 'ISSUED'
	return {
		amountPaid: response.amount_paid !== undefined ? BigInt(String(response.amount_paid)) : response.state === 'UNPAID' ? 0n : amount,
		amountIssued: response.amount_issued !== undefined ? BigInt(String(response.amount_issued)) : issued ? amount : 0n,
	}
}

type QuoteRepos = Pick<CocoConfig['repo'], 'mintOperationRepository' | 'mintQuoteRepository'>

/** The start must not wait long on the mint; settling carries on in the background after this. */
const SETTLE_DEADLINE_MS = 3000

const withDeadline = (work: Promise<void>, ms: number): Promise<void> =>
	Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, ms))])

const isFullyIssued = (quote: Bolt11MintQuote, remote: { amountPaid: bigint; amountIssued: bigint }): boolean => {
	const amount = BigInt(quote.amount.toString())
	return amount > 0n && remote.amountPaid === amount && remote.amountIssued === amount
}

/**
 * Record ISSUED on one pending bolt11 quote, only when both independent facts hold: this device
 * holds a finalized mint operation for it, and the mint has just answered that the full amount
 * is issued. Returns whether it settled the quote.
 */
const settleQuote = async (repos: QuoteRepos, quote: MintQuote, checkRemote: CheckRemoteQuote, log: Log): Promise<boolean> => {
	if (quote.method !== 'bolt11') return false
	try {
		const operations = await repos.mintOperationRepository.getByQuoteId(quote.mintUrl, 'bolt11', quote.quoteId)
		if (!operations.some((operation) => operation.state === 'finalized')) return false
		const remote = await checkRemote(quote.mintUrl, quote.quoteId)
		if (!isFullyIssued(quote, remote)) return false
		await repos.mintQuoteRepository.upsertMintQuote({
			...quote,
			amountPaid: quote.amount,
			amountIssued: quote.amount,
			state: 'ISSUED',
			updatedAt: Date.now(),
		})
		return true
	} catch (error) {
		log('[cashu] settling an issued mint quote failed', error)
		return false
	}
}

/**
 * Settle every pending bolt11 quote whose sats this device already holds (ADR-0075).
 *
 * coco 2.0.0 keeps such a quote `PAID`: its own "issued" fallback is ignored once the quote has a
 * remote observation, and Nutshell's later `ISSUED` answer carries an older `updated_at`, which
 * coco discards as stale. coco then polls the quote for ever.
 */
export async function settleIssuedQuotes(repos: QuoteRepos, checkRemote: CheckRemoteQuote, log: Log): Promise<void> {
	let pending: MintQuote[]
	try {
		pending = await repos.mintQuoteRepository.getPendingMintQuotes('bolt11')
	} catch (error) {
		log('[cashu] listing pending mint quotes failed', error)
		return
	}
	await Promise.all(pending.map((quote) => settleQuote(repos, quote, checkRemote, log)))
}

/**
 * A bolt11 deposit that finalises during the session: ask coco to refresh its quote, and if coco
 * still holds it pending, settle it the same way. coco keeps watching it until the next start.
 */
const watchFinalizedMintOperations = (manager: Manager, repos: QuoteRepos, checkRemote: CheckRemoteQuote, log: Log): void => {
	manager.on('mint-op:finalized', async ({ operation }) => {
		if (operation.method !== 'bolt11') return
		try {
			await manager.quotes.mint.refresh({ mintUrl: operation.mintUrl, quoteId: operation.quoteId })
		} catch (error) {
			log('[cashu] mint quote refresh failed', error)
		}
		const quote = await repos.mintQuoteRepository.getMintQuote(operation.mintUrl, 'bolt11', operation.quoteId).catch(() => null)
		if (quote && quote.method === 'bolt11' && quote.amountIssued.toString() !== quote.amount.toString()) {
			await settleQuote(repos, quote, checkRemote, log)
		}
	})
}
