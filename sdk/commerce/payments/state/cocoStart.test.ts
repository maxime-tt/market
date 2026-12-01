import { describe, expect, test } from 'bun:test'
import { Amount, Manager as CocoManager, MemoryRepositories, type CocoConfig, type Manager } from '@cashu/coco-core'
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
		repo: {
			init: async () => void steps.push('repo'),
			mintOperationRepository: { getByQuoteId: async () => [] },
			mintQuoteRepository: { getPendingMintQuotes: async () => [], getMintQuote: async () => null },
		},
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
		const quote = (quoteId: string, amount = 6) => ({
			mintUrl: 'https://mint.test',
			method: 'bolt11',
			quoteId,
			amount: Amount.from(amount),
			amountPaid: Amount.from(amount),
			amountIssued: Amount.from(0),
			state: 'PAID',
		})
		const setup = (finalized: Record<string, string[]>, remote: Record<string, [number, number]>) => {
			const written: { quoteId: string; state: string; issued: string }[] = []
			const repos = {
				mintQuoteRepository: {
					getPendingMintQuotes: async () => [quote('issued'), quote('waiting'), quote('failed-op'), quote('not-issued')],
					upsertMintQuote: async (q: { quoteId: string; state: string; amountIssued: Amount }) =>
						void written.push({ quoteId: q.quoteId, state: q.state, issued: q.amountIssued.toString() }),
				},
				mintOperationRepository: {
					getByQuoteId: async (_m: string, _method: string, id: string) => (finalized[id] ?? []).map((state) => ({ state })),
				},
			} as unknown as Parameters<typeof settleIssuedQuotes>[0]
			const checked: string[] = []
			const checkRemote = async (_mint: string, id: string) => {
				checked.push(id)
				const [paid, issued] = remote[id] ?? [0, 0]
				if (id === 'boom') throw new Error('mint offline')
				return { amountPaid: BigInt(paid), amountIssued: BigInt(issued) }
			}
			return { repos, written, checked, checkRemote }
		}

		test('settles only a quote with a finalized operation that the mint confirms issued', async () => {
			const { repos, written, checked, checkRemote } = setup(
				{ issued: ['finalized'], 'failed-op': ['failed'], 'not-issued': ['finalized'] },
				{ issued: [6, 6], 'not-issued': [6, 0] },
			)
			await settleIssuedQuotes(repos, checkRemote, () => undefined)
			expect(checked.sort()).toEqual(['issued', 'not-issued'])
			expect(written).toEqual([{ quoteId: 'issued', state: 'ISSUED', issued: '6' }])
		})

		test('a mint that cannot be reached is logged and nothing is written', async () => {
			const { repos, written } = setup({ issued: ['finalized'] }, {})
			const logged: string[] = []
			await settleIssuedQuotes(
				repos,
				async () => {
					throw new Error('mint offline')
				},
				(message) => logged.push(message),
			)
			expect(written).toEqual([])
			expect(logged).toEqual(['[cashu] settling an issued mint quote failed'])
		})
	})

	test('a bolt11 deposit that finalizes mid-session is refreshed, then settled if coco still holds it', async () => {
		const steps: string[] = []
		const gate: { release?: () => void } = {}
		const handlers: Record<string, (payload: unknown) => Promise<void>> = {}
		const refreshed: string[] = []
		const written: string[] = []
		const Ctor = class extends (fakeManagerClass(steps, gate) as unknown as new () => Record<string, unknown>) {
			quotes = { mint: { refresh: async ({ quoteId }: { quoteId: string }) => void refreshed.push(quoteId) } }
			on(event: string, handler: (payload: unknown) => Promise<void>) {
				handlers[event] = handler
				return () => undefined
			}
		} as unknown as typeof Manager
		const stale = {
			mintUrl: 'https://mint.test',
			method: 'bolt11',
			quoteId: 'q1',
			amount: Amount.from(5),
			amountPaid: Amount.from(5),
			amountIssued: Amount.from(0),
		}
		const cfg = config(steps)
		Object.assign((cfg as unknown as { repo: Record<string, unknown> }).repo, {
			mintOperationRepository: { getByQuoteId: async () => [{ state: 'finalized' }] },
			mintQuoteRepository: {
				getPendingMintQuotes: async () => [],
				getMintQuote: async () => stale,
				upsertMintQuote: async (q: { quoteId: string }) => void written.push(q.quoteId),
			},
		})
		const { recovery } = await startCocoManager(
			Ctor,
			cfg,
			() => undefined,
			async () => ({ amountPaid: 5n, amountIssued: 5n }),
		)
		await handlers['mint-op:finalized']?.({ operation: { method: 'bolt11', mintUrl: 'https://mint.test', quoteId: 'q1' } })
		await handlers['mint-op:finalized']?.({ operation: { method: 'onchain', mintUrl: 'https://mint.test', quoteId: 'q2' } })
		await release(gate)
		await recovery
		expect(refreshed).toEqual(['q1'])
		expect(written).toEqual(['q1'])
	})
})
