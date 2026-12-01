import { describe, expect, test } from 'bun:test'

import { NUTZAP_INFO_KIND, type NutzapInfoTemplate } from '@sdk/commerce/payments/wallet/nutzap'
import {
	WALLET_NUTZAP_INFO_UNIT,
	buildWalletNutzapInfoDraft,
	nutzapInfoNeedsPublish,
	type NutzapInfoEventLike,
} from '@sdk/commerce/payments/wallet/nutzapInfo'

// Test-only material: obviously-derived hex, never a real key.
const OWNER = '9'.repeat(64)
const X_ONLY = 'a'.repeat(64)
const LOCK_KEY = `02${X_ONLY}`
const OTHER_LOCK_KEY = `02${'b'.repeat(64)}`
const MINT_A = 'https://mint.a.example'
const MINT_B = 'https://mint.b.example'
const RELAY_A = 'wss://relay.a.example'
const RELAY_B = 'wss://relay.b.example'

const draftOf = (input: { mints?: string[]; relays?: string[]; unit?: string; createdAt?: number } = {}): NutzapInfoTemplate =>
	buildWalletNutzapInfoDraft({
		nutzapPubkey: LOCK_KEY,
		mints: input.mints ?? [MINT_A],
		relays: input.relays ?? [RELAY_A],
		unit: input.unit,
		createdAt: input.createdAt ?? 1_700_000_000,
	})

const publishedEvent = (draft: NutzapInfoTemplate, overrides: Partial<NutzapInfoEventLike> = {}): NutzapInfoEventLike => ({
	id: 'e'.repeat(64),
	pubkey: OWNER,
	created_at: draft.created_at,
	tags: draft.tags,
	...overrides,
})

/** The draft's tags with the mint tags in the given order (to prove order is irrelevant). */
const withMintOrder = (draft: NutzapInfoTemplate, order: string[]): string[][] => {
	const mintTags = new Map(draft.tags.filter((tag) => tag[0] === 'mint').map((tag) => [tag[1], tag]))
	return [...draft.tags.filter((tag) => tag[0] !== 'mint'), ...order.map((mint) => mintTags.get(mint) as string[])]
}

describe('buildWalletNutzapInfoDraft', () => {
	test('is kind 10019, advertises the Cashu P2PK key and the sat unit', () => {
		const draft = draftOf()
		expect(draft.kind).toBe(NUTZAP_INFO_KIND)
		expect(draft.content).toBe('')
		expect(draft.tags).toContainEqual(['pubkey', LOCK_KEY])
		expect(draft.tags).toContainEqual(['mint', MINT_A, WALLET_NUTZAP_INFO_UNIT])
		expect(draft.tags).toContainEqual(['relay', RELAY_A])
	})

	test('accepts an x-only wallet key and produces the "02"-prefixed tag', () => {
		const draft = buildWalletNutzapInfoDraft({ nutzapPubkey: X_ONLY, mints: [MINT_A], relays: [RELAY_A], createdAt: 1 })
		expect(draft.tags).toContainEqual(['pubkey', LOCK_KEY])
	})

	test('an odd-Y wallet key ("03" compressed) still advertises the "02"-prefixed lock key', () => {
		// The wallet stores a parity-correct compressed key, which for an odd-Y point is "03"+x.
		// NIP-61 pins the tag to "02" whatever the parity: the mint strips the prefix and verifies
		// BIP-340 over x-only, and a "03" tag is not a valid NIP-61 lock key.
		const draft = buildWalletNutzapInfoDraft({ nutzapPubkey: `03${X_ONLY}`, mints: [MINT_A], relays: [RELAY_A], createdAt: 1 })
		expect(draft.tags).toContainEqual(['pubkey', LOCK_KEY])
		expect(draft.tags).not.toContainEqual(['pubkey', `03${X_ONLY}`])
	})

	test('is deterministic: sorted, deduped, and independent of input order', () => {
		const first = draftOf({ mints: [MINT_B, MINT_A, `${MINT_A}/`, MINT_B], relays: [RELAY_B, RELAY_A, `${RELAY_A}/`] })
		const second = draftOf({ mints: [MINT_A, MINT_B], relays: [RELAY_A, RELAY_B] })
		expect(first.tags).toEqual(second.tags)
		expect(first.tags.filter((tag) => tag[0] === 'mint').map((tag) => tag[1])).toEqual([MINT_A, MINT_B])
		expect(first.tags.filter((tag) => tag[0] === 'relay').map((tag) => tag[1])).toEqual([RELAY_A, RELAY_B])
	})

	test('drops empty mints and relays instead of emitting malformed tags', () => {
		const draft = draftOf({ mints: ['', '  ', MINT_A], relays: ['', RELAY_A] })
		expect(draft.tags.filter((tag) => tag[0] === 'mint')).toHaveLength(1)
		expect(draft.tags.filter((tag) => tag[0] === 'relay')).toHaveLength(1)
	})
})

describe('nutzapInfoNeedsPublish', () => {
	test('no previous event -> true', () => {
		expect(nutzapInfoNeedsPublish(null, draftOf())).toBe(true)
		expect(nutzapInfoNeedsPublish(undefined, draftOf())).toBe(true)
	})

	test('the same key, mints, units and relays -> false', () => {
		const draft = draftOf()
		expect(nutzapInfoNeedsPublish(publishedEvent(draft), draft)).toBe(false)
	})

	test('a changed lock key -> true', () => {
		const draft = draftOf()
		const last = publishedEvent(draft, {
			tags: draft.tags.map((tag) => (tag[0] === 'pubkey' ? ['pubkey', OTHER_LOCK_KEY] : tag)),
		})
		expect(nutzapInfoNeedsPublish(last, draft)).toBe(true)
	})

	test('an added or removed mint -> true', () => {
		const draft = draftOf({ mints: [MINT_A, MINT_B] })
		expect(nutzapInfoNeedsPublish(publishedEvent(draftOf({ mints: [MINT_A] })), draft)).toBe(true)
		expect(nutzapInfoNeedsPublish(publishedEvent(draftOf({ mints: [MINT_A, MINT_B, 'https://mint.c.example'] })), draft)).toBe(true)
	})

	test('a reordered mint list or a differently-spelled, equivalent URL -> false', () => {
		const draft = draftOf({ mints: [MINT_A, MINT_B] })
		const reordered = publishedEvent(draft, { tags: withMintOrder(draft, [MINT_B, MINT_A]) })
		expect(nutzapInfoNeedsPublish(reordered, draft)).toBe(false)

		const respelled = publishedEvent(draftOf({ mints: [`${MINT_A.toUpperCase()}/`, MINT_B] }))
		expect(nutzapInfoNeedsPublish(respelled, draft)).toBe(false)
	})

	test('a changed unit on a mint tag -> true', () => {
		const draft = draftOf()
		const withoutUnit = publishedEvent(draft, {
			tags: draft.tags.map((tag) => (tag[0] === 'mint' ? ['mint', tag[1]] : tag)),
		})
		expect(nutzapInfoNeedsPublish(withoutUnit, draft)).toBe(true)

		const usdOnly = publishedEvent(draft, {
			tags: draft.tags.map((tag) => (tag[0] === 'mint' ? ['mint', tag[1], 'usd'] : tag)),
		})
		expect(nutzapInfoNeedsPublish(usdOnly, draft)).toBe(true)
	})

	test('a changed relay set -> true; a reordered or trailing-slash relay set -> false', () => {
		const draft = draftOf({ relays: [RELAY_A, RELAY_B] })
		const otherRelay = publishedEvent(draftOf({ relays: [RELAY_A] }))
		expect(nutzapInfoNeedsPublish(otherRelay, draft)).toBe(true)

		const reordered = publishedEvent(draft, {
			tags: [['relay', RELAY_B], ['relay', `${RELAY_A}/`], ...draft.tags.filter((tag) => tag[0] !== 'relay')],
		})
		expect(nutzapInfoNeedsPublish(reordered, draft)).toBe(false)
	})

	test('a "03"-prefixed previous pubkey tag -> true (not a valid NIP-61 lock key)', () => {
		const draft = draftOf()
		const last = publishedEvent(draft, {
			tags: draft.tags.map((tag) => (tag[0] === 'pubkey' ? ['pubkey', `03${X_ONLY}`] : tag)),
		})
		expect(nutzapInfoNeedsPublish(last, draft)).toBe(true)
	})

	test('a previous pubkey tag equal to the author identity key -> true (NIP-61 L40)', () => {
		const draft = draftOf()
		const xOnlyIdentity = publishedEvent(draft, {
			pubkey: X_ONLY,
			tags: draft.tags.map((tag) => (tag[0] === 'pubkey' ? ['pubkey', X_ONLY] : tag)),
		})
		expect(nutzapInfoNeedsPublish(xOnlyIdentity, draft)).toBe(true)

		const compressedIdentity = publishedEvent(draft, {
			pubkey: X_ONLY,
			tags: draft.tags.map((tag) => (tag[0] === 'pubkey' ? ['pubkey', `02${X_ONLY}`] : tag)),
		})
		expect(nutzapInfoNeedsPublish(compressedIdentity, draft)).toBe(true)
	})

	test('a previous event with no pubkey tag -> true', () => {
		const draft = draftOf()
		const noKey = publishedEvent(draft, { tags: draft.tags.filter((tag) => tag[0] !== 'pubkey') })
		expect(nutzapInfoNeedsPublish(noKey, draft)).toBe(true)
	})
})