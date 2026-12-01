import { describe, expect, test } from 'bun:test'

import type { NutzapInfoTemplate } from '@sdk/commerce/payments/wallet/nutzap'
import type { NutzapInfoEventLike } from '@sdk/commerce/payments/wallet/nutzapInfo'
import {
	publishWalletNutzapInfo,
	type NutzapInfoPorts,
	type WalletNutzapInfoInput,
} from '@platform/web/wallet/publishNutzapInfo'

const OWNER = '9'.repeat(64)
const X_ONLY = 'a'.repeat(64)
const LOCK_KEY = `02${X_ONLY}`
const MINT_A = 'https://mint.a.example'
const MINT_B = 'https://mint.b.example'
const RELAY_A = 'wss://relay.a.example'
const RELAY_B = 'wss://relay.b.example'
const NOW = () => 1_700_000_000_000

interface FakePorts {
	ports: NutzapInfoPorts
	reads: () => number
	published: NutzapInfoTemplate[]
	latest: NutzapInfoEventLike | null
}

const fakePorts = (options: {
	readThrows?: boolean
	publishThrows?: boolean
	refusePublish?: boolean
	latest?: NutzapInfoEventLike | null
} = {}): FakePorts => {
	const fake: FakePorts = {
		reads: () => reads,
		published: [],
		latest: options.latest ?? null,
		ports: null as unknown as NutzapInfoPorts,
	}
	let reads = 0
	fake.ports = {
		read: {
			readLatest: async () => {
				reads += 1
				if (options.readThrows) throw new Error('every relay refused the read')
				return fake.latest
			},
		},
		publish: {
			publish: async (draft) => {
				if (options.publishThrows) throw new Error('relay connection dropped')
				fake.published.push(draft)
				if (options.refusePublish) return { eventId: null, accepted: false, detail: 'no relay accepted the nutzap-info event' }
				// The relay would now hold this event: make it the next read's answer.
				const publishedId = `event-${fake.published.length}`
				fake.latest = { id: publishedId, pubkey: OWNER, created_at: draft.created_at, tags: draft.tags }
				return { eventId: publishedId, accepted: true }
			},
		},
	}
	return fake
}

const input = (overrides: Partial<WalletNutzapInfoInput> = {}): WalletNutzapInfoInput => ({
	ownerPubkey: OWNER,
	walletP2pk: LOCK_KEY,
	mints: [MINT_A],
	relays: [RELAY_A],
	now: NOW,
	...overrides,
})

const relayerChanged = () => ({
	id: 'stale-event',
	pubkey: OWNER,
	created_at: 1_600_000_000,
	tags: [
		['relay', RELAY_B],
		['mint', MINT_A, 'sat'],
		['pubkey', LOCK_KEY],
	],
})

describe('publishWalletNutzapInfo', () => {
	test('publishes once, then reports unchanged for the same inputs', async () => {
		const fake = fakePorts()
		const first = await publishWalletNutzapInfo(input(), fake.ports)
		expect(first).toEqual({ outcome: 'published', eventId: 'event-1' })
		expect(fake.published).toHaveLength(1)

		const second = await publishWalletNutzapInfo(input(), fake.ports)
		expect(second).toEqual({ outcome: 'unchanged', eventId: 'event-1' })
		expect(fake.published).toHaveLength(1)
		expect(fake.reads()).toBe(2)
	})

	test('publishes when the mint set changes', async () => {
		const fake = fakePorts()
		await publishWalletNutzapInfo(input(), fake.ports)
		const changed = await publishWalletNutzapInfo(input({ mints: [MINT_A, MINT_B] }), fake.ports)
		expect(changed).toEqual({ outcome: 'published', eventId: 'event-2' })
		expect(fake.published).toHaveLength(2)
	})

	test('replaces a stale event whose relay set differs', async () => {
		const fake = fakePorts({ latest: relayerChanged() })
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result).toEqual({ outcome: 'published', eventId: 'event-1' })
		expect(fake.published[0].tags).toContainEqual(['relay', RELAY_A])
	})

	test('a 03-prefixed previous pubkey tag is replaced with the wallet lock key', async () => {
		const fake = fakePorts({
			latest: { id: 'bad-key', pubkey: OWNER, created_at: 1, tags: [['mint', MINT_A, 'sat'], ['pubkey', `03${X_ONLY}`]] },
		})
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result.outcome).toBe('published')
		expect(fake.published[0].tags).toContainEqual(['pubkey', LOCK_KEY])
	})

	test('a previous event advertising the identity key is replaced, not trusted', async () => {
		const fake = fakePorts({
			latest: {
				id: 'identity-key',
				pubkey: OWNER,
				created_at: 1,
				tags: [['relay', RELAY_A], ['mint', MINT_A, 'sat'], ['pubkey', OWNER]],
			},
		})
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result.outcome).toBe('published')
		expect(fake.published[0].tags).toContainEqual(['pubkey', LOCK_KEY])
	})

	test('no wallet key -> no-wallet-key, and nothing is read or published', async () => {
		const fake = fakePorts()
		const result = await publishWalletNutzapInfo(input({ walletP2pk: null }), fake.ports)
		expect(result.outcome).toBe('no-wallet-key')
		expect(fake.reads()).toBe(0)
		expect(fake.published).toHaveLength(0)
	})

	test('a "03"-prefixed wallet key (odd-Y point) publishes the "02"-prefixed lock key', async () => {
		// The wallet stores a parity-correct compressed key, so an odd-Y wallet key IS "03"+x.
		// NIP-61 pins the tag to "02"+x, so this must publish, not refuse.
		const fake = fakePorts()
		const result = await publishWalletNutzapInfo(input({ walletP2pk: `03${X_ONLY}` }), fake.ports)
		expect(result.outcome).toBe('published')
		expect(fake.published).toHaveLength(1)
		expect(fake.published[0].tags).toContainEqual(['pubkey', LOCK_KEY])
	})

	test('refuses to publish a draft whose pubkey tag is the identity key', async () => {
		const fake = fakePorts()
		const result = await publishWalletNutzapInfo(input({ ownerPubkey: X_ONLY, walletP2pk: X_ONLY }), fake.ports)
		expect(result.outcome).toBe('publish-failed')
		expect(fake.reads()).toBe(0)
		expect(fake.published).toHaveLength(0)
	})

	test('a throwing publish is a publish-failed outcome, not a throw', async () => {
		const fake = fakePorts({ publishThrows: true })
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result.outcome).toBe('publish-failed')
		if (result.outcome !== 'publish-failed') throw new Error('unreachable')
		expect(result.detail).toContain('relay connection dropped')
	})

	test('a zero-ACK publish is a publish-failed outcome with detail', async () => {
		const fake = fakePorts({ refusePublish: true })
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result).toEqual({ outcome: 'publish-failed', detail: 'no relay accepted the nutzap-info event' })
	})

	test('an inconclusive read is a publish-failed outcome, not an unchanged guess', async () => {
		const fake = fakePorts({ readThrows: true })
		const result = await publishWalletNutzapInfo(input(), fake.ports)
		expect(result.outcome).toBe('publish-failed')
		expect(fake.published).toHaveLength(0)
	})
})