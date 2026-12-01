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

	return { manager, recovery: runRecovery(manager, log) }
}
