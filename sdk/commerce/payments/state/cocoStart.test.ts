import { describe, expect, test } from 'bun:test'
import { Manager as CocoManager, MemoryRepositories, type CocoConfig, type Manager } from '@cashu/coco-core'
import { settleIssuedQuotes, startCocoManager } from './cocoStart'

/** A stand-in for coco's Manager that records each start-up step (ADR-0074). */
const fakeManagerClass = (steps: string[], recovery: { release?: () => void; failSend?: boolean }) =>
	class {
		ops = {
			send: {
				recovery: {
					run: async () => {
						steps.push('recover:send')
						await new Promise<void>((resolve) => (recovery.release = resolve))
						if (recovery.failSend) throw new Error('mint unreachable')
					},
				},
			},
			melt: { recovery: { run: async () => void steps.push('recover:melt') } },
		}
		quotes = { mint: { listPending: async () => [], refresh: async () => undefined } }
		on() {
			return () => undefined
		}
		async initPlugins() {
			steps.push('plugins')
		}
		async reconcileLegacyMintQuotes() {
			steps.push('reconcile')
		}
		async enableMintOperationWatcher() {
			steps.push('watch:mint')
		}
		async enableProofStateWatcher() {
			steps.push('watch:proofs')
		}
		async enableMeltQuoteWatcher() {
			steps.push('watch:melt')
		}
		async enableMintOperationProcessor() {
			steps.push('process:mint')
		}
		async enableMeltSettlementProcessor() {
			steps.push('process:melt')
		}
		async recoverPendingPaymentRequestReceiveAttempts() {
			steps.push('recover:payment-request')
		}
		async recoverPendingMintOperations() {
			steps.push('recover:mint')
		}
	} as unknown as typeof Manager

const config = (steps: string[], extra: Partial<CocoConfig> = {}): CocoConfig =>
	({
		repo: { init: async () => void steps.push('repo'), mintOperationRepository: { getByQuoteId: async () => [] } },
		seedGetter: async () => new Uint8Array(64),
		...extra,
	}) as unknown as CocoConfig

/** Wait for the send recovery pass to start, then let it finish. */
const release = async (gate: { release?: () => void }): Promise<void> => {
	while (!gate.release) await new Promise((resolve) => setTimeout(resolve, 0))
	gate.release()
}

const START = ['repo', 'plugins', 'reconcile', 'watch:mint', 'watch:proofs', 'watch:melt', 'process:mint', 'process:melt']

describe('startCocoManager (ADR-0074)', () => {
	test('returns the manager before recovery finishes, in initializeCoco order', async () => {
		const steps: string[] = []
		const gate: { release?: () => void } = {}
		const { manager, recovery } = await startCocoManager(fakeManagerClass(steps, gate), config(steps))

		expect(manager).toBeDefined()
		while (!gate.release) await new Promise((resolve) => setTimeout(resolve, 0))
		expect(steps).toEqual([...START, 'recover:send'])

		gate.release()
		await recovery
		expect(steps).toEqual([...START, 'recover:send', 'recover:melt', 'recover:payment-request', 'recover:mint'])
	})

	test('a failed recovery pass is logged and the rest still run', async () => {
		const steps: string[] = []
		const gate: { release?: () => void; failSend?: boolean } = { failSend: true }
		const logged: string[] = []
		const { recovery } = await startCocoManager(fakeManagerClass(steps, gate), config(steps), (message) => logged.push(message))
		await release(gate)
		await recovery
		expect(logged).toEqual(['[cashu] send recovery failed'])
		expect(steps.slice(-3)).toEqual(['recover:melt', 'recover:payment-request', 'recover:mint'])
	})

	test('disabled watchers and processors are skipped, as in initializeCoco', async () => {
		const steps: string[] = []
		const gate: { release?: () => void } = {}
		const { recovery } = await startCocoManager(
			fakeManagerClass(steps, gate),
			config(steps, {
				watchers: { meltQuoteWatcher: { disabled: true } },
				processors: { meltSettlementProcessor: { disabled: true } },
			} as Partial<CocoConfig>),
		)
		await release(gate)
		await recovery
		expect(steps).not.toContain('watch:melt')
		expect(steps).not.toContain('process:melt')
	})

	test('starts the real coco 2.0.0 Manager', async () => {
		const { manager, recovery } = await startCocoManager(CocoManager, {
			repo: new MemoryRepositories(),
			seedGetter: async () => new Uint8Array(64),
		})
		await recovery
		expect(manager).toBeInstanceOf(CocoManager)
		await manager.dispose?.()
	})

	describe('settleIssuedQuotes (ADR-0075)', () => {
		const quote = (quoteId: string) => ({ mintUrl: 'https://mint.test', method: 'bolt11', quoteId })
		const setup = (finalized: Record<string, string[]>, failRefresh = false) => {
			const refreshed: string[] = []
			const manager = {
				quotes: {
					mint: {
						listPending: async () => [quote('issued'), quote('waiting'), quote('failed-op')],
						refresh: async ({ quoteId }: { quoteId: string }) => {
							if (failRefresh) throw new Error('mint offline')
							refreshed.push(quoteId)
						},
					},
				},
			} as unknown as Manager
			const repo = {
				mintOperationRepository: {
					getByQuoteId: async (_m: string, _method: string, id: string) => (finalized[id] ?? []).map((state) => ({ state })),
				},
			} as unknown as Parameters<typeof settleIssuedQuotes>[1]
			return { manager, repo, refreshed }
		}

		test('re-reads only pending quotes whose mint operation finalized', async () => {
			const { manager, repo, refreshed } = setup({ issued: ['finalized'], 'failed-op': ['failed'] })
			await settleIssuedQuotes(manager, repo, () => undefined)
			expect(refreshed).toEqual(['issued'])
		})

		test('a failed refresh is logged and never throws', async () => {
			const { manager, repo } = setup({ issued: ['finalized'] }, true)
			const logged: string[] = []
			await settleIssuedQuotes(manager, repo, (message) => logged.push(message))
			expect(logged).toEqual(['[cashu] mint quote refresh failed'])
		})
	})

	test('a bolt11 mint operation that finalizes refreshes its quote', async () => {
		const steps: string[] = []
		const gate: { release?: () => void } = {}
		const handlers: Record<string, (payload: unknown) => void> = {}
		const refreshed: string[] = []
		const Ctor = class extends (fakeManagerClass(steps, gate) as unknown as new () => Record<string, unknown>) {
			quotes = { mint: { listPending: async () => [], refresh: async ({ quoteId }: { quoteId: string }) => void refreshed.push(quoteId) } }
			on(event: string, handler: (payload: unknown) => void) {
				handlers[event] = handler
				return () => undefined
			}
		} as unknown as typeof Manager
		const { recovery } = await startCocoManager(Ctor, config(steps))
		handlers['mint-op:finalized']?.({ operation: { method: 'bolt11', mintUrl: 'https://mint.test', quoteId: 'q1' } })
		handlers['mint-op:finalized']?.({ operation: { method: 'onchain', mintUrl: 'https://mint.test', quoteId: 'q2' } })
		await release(gate)
		await recovery
		expect(refreshed).toEqual(['q1'])
	})
})
