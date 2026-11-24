import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { indexedDB, IDBKeyRange } from 'fake-indexeddb'
import { IdbDb, IndexedDbRepositories } from '@cashu/coco-indexeddb'

const originalDependencies = { ...IdbDb.dependencies }
const databases: IdbDb[] = []
const names: string[] = []

beforeAll(() => {
	IdbDb.dependencies.indexedDB = indexedDB
	IdbDb.dependencies.IDBKeyRange = IDBKeyRange
})

afterAll(async () => {
	for (const db of databases) db.close()
	for (const name of names) await new IdbDb({ name }).delete()
	IdbDb.dependencies.indexedDB = originalDependencies.indexedDB
	IdbDb.dependencies.IDBKeyRange = originalDependencies.IDBKeyRange
})

function databaseName(): string {
	const name = `coco-migration-test-${crypto.randomUUID()}`
	names.push(name)
	return name
}

function legacyDatabase(name: string, version: 26 | 27): IdbDb {
	const db = new IdbDb({ name })
	databases.push(db)
	db.version(version).stores({
		coco_cashu_mints: '&mintUrl, name, updatedAt, trusted',
		coco_cashu_keysets: '&[mintUrl+id], mintUrl, id, updatedAt, unit',
		coco_cashu_counters: '&[mintUrl+keysetId]',
		coco_cashu_proofs:
			'&[mintUrl+secret], [mintUrl+state], [mintUrl+unit+state], [mintUrl+id+state], [mintUrl+id+unit+state], [mintUrl+unit+id+state], [unit+state], state, mintUrl, unit, id, usedByOperationId, createdByOperationId',
		coco_cashu_mint_quotes: '&[mintUrl+quote], state, mintUrl',
		...(version === 27 && { coco_cashu_canonical_mint_quotes: '&[mintUrl+method+quoteId], state, mintUrl, method' }),
		coco_cashu_melt_quotes: '&[mintUrl+quote], state, mintUrl',
		coco_cashu_history: '++id, mintUrl, type, createdAt, [mintUrl+quoteId+type], [mintUrl+operationId]',
		coco_cashu_keypairs: '&publicKey, createdAt, derivationIndex',
		coco_cashu_send_operations: '&id, state, mintUrl, createdAt',
		coco_cashu_melt_operations: '&id, state, mintUrl, createdAt, [mintUrl+quoteId]',
		coco_cashu_receive_operations: '&id, state, mintUrl, createdAt',
		coco_cashu_auth_sessions: '&mintUrl',
		coco_cashu_mint_operations:
			version === 27
				? '&id, state, mintUrl, createdAt, [mintUrl+quoteId], [mintUrl+method+quoteId]'
				: '&id, state, mintUrl, createdAt, [mintUrl+quoteId]',
		coco_cashu_payment_request_receive_operations: '&id, state, requestId',
		coco_cashu_payment_request_receive_attempts:
			'&id, requestOperationId, requestId, state, &[requestOperationId+payloadHash], [requestId+payloadHash], &transportMessageId, &receiveOperationId',
	})
	return db
}

describe('Coco IndexedDB melt quote migration', () => {
	test('upgrades the previous app wallet schema without losing its proofs or quotes', async () => {
		const name = databaseName()
		const legacy = new IdbDb({ name })
		databases.push(legacy)
		legacy.version(2).stores({
			coco_cashu_mints: '&mintUrl, name, updatedAt, trusted',
			coco_cashu_keysets: '&[mintUrl+id], mintUrl, id, updatedAt',
			coco_cashu_counters: '&[mintUrl+keysetId]',
			coco_cashu_proofs: '&[mintUrl+secret], [mintUrl+state], [mintUrl+id+state], state, mintUrl, id',
			coco_cashu_mint_quotes: '&[mintUrl+quote], state, mintUrl',
			coco_cashu_melt_quotes: '&[mintUrl+quote], state, mintUrl',
			coco_cashu_history: '++id, mintUrl, type, createdAt, [mintUrl+quoteId+type]',
		})
		const quote = { mintUrl: 'https://mint.example', quote: 'q1', state: 'UNPAID', request: 'invoice', amount: 10 }
		const proof = { mintUrl: quote.mintUrl, secret: 'proof-secret', id: 'keyset', state: 'ready', amount: 10, C: 'proof' }
		await legacy.table('coco_cashu_melt_quotes').add(quote)
		await legacy.table('coco_cashu_proofs').add(proof)
		legacy.close()

		const repos = new IndexedDbRepositories({ name })
		databases.push(repos.db)
		await repos.init()
		await repos.db.open()
		expect(await repos.db.table('coco_cashu_melt_quotes').get([quote.mintUrl, 'bolt11', 'q1'])).toMatchObject({
			mintUrl: quote.mintUrl,
			quote: 'q1',
			quoteId: 'q1',
			state: 'UNPAID',
			amount: '10',
			request: 'invoice',
		})
		expect(await repos.db.table('coco_cashu_proofs').get([quote.mintUrl, proof.secret])).toMatchObject({
			mintUrl: proof.mintUrl,
			secret: proof.secret,
			id: proof.id,
			state: proof.state,
			C: proof.C,
			amount: '10',
			unit: 'sat',
		})
		expect(await repos.proofRepository.getReadyProofs(quote.mintUrl)).toHaveLength(1)
	})

	for (const version of [26, 27] as const) {
		test(`upgrades v${version} while preserving quotes, proofs and operations`, async () => {
			const name = databaseName()
			const legacy = legacyDatabase(name, version)
			const quote = { mintUrl: 'https://mint.example', quote: 'q1', state: 'PENDING', request: 'invoice', amount: '10' }
			const proof = { mintUrl: quote.mintUrl, secret: 'proof-secret', id: 'keyset', state: 'ready', amount: '10' }
			const operation = {
				id: 'operation',
				mintUrl: quote.mintUrl,
				method: 'bolt11',
				quoteId: 'q2',
				state: 'pending',
				amount: '20',
				fee_reserve: '1',
				methodData: { invoice: 'invoice2' },
			}
			await legacy.table('coco_cashu_melt_quotes').add(quote)
			await legacy.table('coco_cashu_proofs').add(proof)
			await legacy.table('coco_cashu_melt_operations').add(operation)
			legacy.close()

			const repos = new IndexedDbRepositories({ name })
			databases.push(repos.db)
			await repos.init()
			await repos.db.open()
			expect(await repos.db.table('coco_cashu_melt_quotes').get([quote.mintUrl, 'bolt11', 'q1'])).toMatchObject({
				...quote,
				method: 'bolt11',
				quoteId: 'q1',
				lastObservedRemoteState: 'PENDING',
			})
			expect(await repos.db.table('coco_cashu_melt_quotes').get([quote.mintUrl, 'bolt11', 'q2'])).toMatchObject({
				mintUrl: quote.mintUrl,
				method: 'bolt11',
				quoteId: 'q2',
				state: 'PENDING',
				request: 'invoice2',
			})
			expect(await repos.db.table('coco_cashu_proofs').get([quote.mintUrl, proof.secret])).toEqual(proof)
			expect(await repos.db.table('coco_cashu_melt_operations').get(operation.id)).toEqual(operation)
			expect(repos.db.tables.map((table) => table.name)).not.toContain('coco_cashu_melt_quotes_migration')
		})
	}

	test('preserves quotes in a database already using the v28 key', async () => {
		const name = databaseName()
		const existing = legacyDatabase(name, 27)
		existing.version(28).stores({ coco_cashu_melt_quotes: '&[mintUrl+method+quoteId], state, mintUrl, method' })
		const quote = { mintUrl: 'https://mint.example', method: 'bolt11', quoteId: 'q1', state: 'PENDING' }
		await existing.table('coco_cashu_melt_quotes').add(quote)
		existing.close()

		const repos = new IndexedDbRepositories({ name })
		databases.push(repos.db)
		await repos.init()
		expect(await repos.db.table('coco_cashu_melt_quotes').get([quote.mintUrl, quote.method, quote.quoteId])).toEqual(quote)
		expect(repos.db.tables.map((table) => table.name)).not.toContain('coco_cashu_melt_quotes_migration')
	})

	test('a fresh database opens with the current schema', async () => {
		const name = databaseName()
		const repos = new IndexedDbRepositories({ name })
		databases.push(repos.db)
		await repos.init()
		await repos.db.open()
		expect(repos.db.table('coco_cashu_melt_quotes').schema.primKey.keyPath).toEqual(['mintUrl', 'method', 'quoteId'])
		expect(repos.db.tables.map((table) => table.name)).not.toContain('coco_cashu_melt_quotes_migration')
		const quote = { mintUrl: 'https://mint.example', method: 'bolt11', quoteId: 'q1', state: 'PENDING' }
		await repos.db.table('coco_cashu_melt_quotes').add(quote)
		repos.db.close()

		const reopened = new IndexedDbRepositories({ name })
		databases.push(reopened.db)
		await reopened.init()
		expect(await reopened.db.table('coco_cashu_melt_quotes').get([quote.mintUrl, quote.method, quote.quoteId])).toEqual(quote)
	})

	test('a conflicting migrated key aborts the upgrade and leaves the old records intact', async () => {
		const name = databaseName()
		const legacy = legacyDatabase(name, 27)
		const quotes = [
			{ mintUrl: 'https://mint.example', quote: 'q1', quoteId: 'same', state: 'PENDING' },
			{ mintUrl: 'https://mint.example', quote: 'q2', quoteId: 'same', state: 'UNPAID' },
		]
		await legacy.table('coco_cashu_melt_quotes').bulkAdd(quotes)
		const proof = { mintUrl: 'https://mint.example', secret: 'proof-secret', state: 'ready' }
		await legacy.table('coco_cashu_proofs').add(proof)
		legacy.close()

		const repos = new IndexedDbRepositories({ name })
		databases.push(repos.db)
		await repos.init()
		await expect(Promise.resolve(repos.db.open())).rejects.toThrow()
		repos.db.close()

		const reopened = legacyDatabase(name, 27)
		expect(await reopened.table('coco_cashu_melt_quotes').toArray()).toEqual(quotes)
		expect(reopened.table('coco_cashu_melt_quotes').schema.primKey.keyPath).toEqual(['mintUrl', 'quote'])
		expect(await reopened.table('coco_cashu_proofs').get([proof.mintUrl, proof.secret])).toEqual(proof)
	})
})
