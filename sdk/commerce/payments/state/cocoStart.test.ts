import { describe, expect, test } from 'bun:test'
import { Manager as CocoManager, MemoryRepositories, type CocoConfig, type Manager } from '@cashu/coco-core'
import { startCocoManager } from './cocoStart'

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
	({ repo: { init: async () => void steps.push('repo') }, seedGetter: async () => new Uint8Array(64), ...extra }) as unknown as CocoConfig

const START = ['repo', 'plugins', 'reconcile', 'watch:mint', 'watch:proofs', 'watch:melt', 'process:mint', 'process:melt']

describe('startCocoManager (ADR-0074)', () => {
	test('returns the manager before recovery finishes, in initializeCoco order', async () => {
		const steps: string[] = []
		const gate: { release?: () => void } = {}
		const { manager, recovery } = await startCocoManager(fakeManagerClass(steps, gate), config(steps))

		expect(manager).toBeDefined()
		expect(steps).toEqual([...START, 'recover:send'])

		gate.release?.()
		await recovery
		expect(steps).toEqual([...START, 'recover:send', 'recover:melt', 'recover:payment-request', 'recover:mint'])
	})

	test('a failed recovery pass is logged and the rest still run', async () => {
		const steps: string[] = []
		const gate: { release?: () => void; failSend?: boolean } = { failSend: true }
		const logged: string[] = []
		const { recovery } = await startCocoManager(fakeManagerClass(steps, gate), config(steps), (message) => logged.push(message))
		gate.release?.()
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
		gate.release?.()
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
})
