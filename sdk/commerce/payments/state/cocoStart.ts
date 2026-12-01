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
import type { CocoConfig, Manager } from '@cashu/coco-core'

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

const runRecovery = async (manager: Manager, log: (message: string, error: unknown) => void): Promise<void> => {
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
	log: (message: string, error: unknown) => void = (message, error) => console.warn(message, error),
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

	const watchers = config.watchers
	if (!watchers?.mintOperationWatcher?.disabled) await manager.enableMintOperationWatcher(watchers?.mintOperationWatcher)
	if (!watchers?.proofStateWatcher?.disabled) await manager.enableProofStateWatcher(watchers?.proofStateWatcher)
	if (!watchers?.meltQuoteWatcher?.disabled) await manager.enableMeltQuoteWatcher(watchers?.meltQuoteWatcher)

	const processors = config.processors
	if (!processors?.mintOperationProcessor?.disabled) await manager.enableMintOperationProcessor(processors?.mintOperationProcessor)
	if (!processors?.meltSettlementProcessor?.disabled) await manager.enableMeltSettlementProcessor(processors?.meltSettlementProcessor)

	watchFinalizedMintOperations(manager, log)
	const recovery = settleIssuedQuotes(manager, config.repo, log).then(() => runRecovery(manager, log))
	return { manager, recovery }
}

type MintOperationLookup = Pick<CocoConfig['repo'], 'mintOperationRepository'>

const refreshQuote = async (
	manager: Manager,
	mintUrl: string,
	quoteId: string,
	log: (message: string, error: unknown) => void,
): Promise<void> => {
	try {
		await manager.quotes.mint.refresh({ mintUrl, quoteId })
	} catch (error) {
		log('[cashu] mint quote refresh failed', error)
	}
}

/**
 * Re-read, once, every pending bolt11 quote whose sats this device already holds (ADR-0075).
 *
 * coco 2.0.0 ignores its own "issued" fallback once a quote has a remote observation, so a deposit
 * polled while it was being paid stays `PAID` after its mint operation finalises, and coco then polls
 * it for ever. The refresh asks the mint, and its `ISSUED` answer ends coco's watch.
 */
export async function settleIssuedQuotes(
	manager: Manager,
	repo: MintOperationLookup,
	log: (message: string, error: unknown) => void,
): Promise<void> {
	let pending: Awaited<ReturnType<Manager['quotes']['mint']['listPending']>>
	try {
		pending = await manager.quotes.mint.listPending({ method: 'bolt11' })
	} catch (error) {
		log('[cashu] listing pending mint quotes failed', error)
		return
	}
	for (const quote of pending) {
		try {
			const operations = await repo.mintOperationRepository.getByQuoteId(quote.mintUrl, 'bolt11', quote.quoteId)
			if (!operations.some((operation) => operation.state === 'finalized')) continue
		} catch (error) {
			log('[cashu] reading mint operations failed', error)
			continue
		}
		await refreshQuote(manager, quote.mintUrl, quote.quoteId, log)
	}
}

/** A bolt11 deposit that finalises during the session gets its quote re-read the same way. */
const watchFinalizedMintOperations = (manager: Manager, log: (message: string, error: unknown) => void): void => {
	manager.on('mint-op:finalized', ({ operation }) => {
		if (operation.method !== 'bolt11') return
		void refreshQuote(manager, operation.mintUrl, operation.quoteId, log)
	})
}
