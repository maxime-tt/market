/**
 * `useV4vRecipientQualification.test.tsx` — the create form's V4V recipient
 * gate, over a fake 10019 source.
 *
 * The pure rule has its own test (`sdk/commerce/auctions/v4vRecipient.test.ts`);
 * this file pins the wiring: a qualified recipient surfaces the `"02"`+x lock
 * key, every refusal reason surfaces its own sentence, a source that throws is a
 * named failure rather than a crash, and an unqualified `v4v` row closes the
 * create's submit gate (with the qualified row opening it). `validator` rows and
 * blank rows are untouched.
 *
 * No network: the source and the chain-mint read are injected. The hook's
 * default source is never called here.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import type { NutzapInfoSource } from '@sdk/commerce/payments/wallet/nutzap'
import type { AuctionV4vSplitRowInput } from '@sdk/commerce/auctions/auctionForm'
import type { Event } from '@sdk/core/nostr-io'
import { V4V_RECIPIENT_REFUSAL_TEXT } from '@sdk/commerce/auctions/v4vRecipient'
import type {
	UseV4vRecipientQualificationResult,
	V4vQualificationFailureReason,
} from './useV4vRecipientQualification'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const happyWindow = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(happyWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, {
			value: Reflect.get(happyWindow, key),
			configurable: true,
			writable: true,
		})
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns stays Bun's.
	}
}

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
})

// ---------------------------------------------------------------------------
// Fixtures — fixed, obviously-derived bytes. Never a real key.
// ---------------------------------------------------------------------------

const toHex = (bytes: Uint8Array): string =>
	Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')

const compressed = (secret: Uint8Array): string => toHex(secp256k1.getPublicKey(secret, true))
const xOnly = (secret: Uint8Array): string => compressed(secret).slice(2)

/** The first secret fill in 1..255 whose compressed point carries `02`, so parity is chosen, not hoped for. */
const secretWithEvenY = (): Uint8Array => {
	for (let fill = 1; fill <= 255; fill += 1) {
		const candidate = new Uint8Array(32).fill(fill)
		if (compressed(candidate).startsWith('02')) return candidate
	}
	throw new Error('no secret fills an even-Y point')
}

const RECIPIENT = xOnly(new Uint8Array(32).fill(0x11))
const LOCK_KEY = `02${xOnly(secretWithEvenY())}`
const MINT = 'https://mint.example.com'
const OTHER_MINT = 'https://other.example.com'

interface InfoEvent {
	id: string
	pubkey: string
	created_at: number
	tags: string[][]
}

const infoOf = (tags: string[][], author = RECIPIENT): InfoEvent => ({
	id: 'b'.repeat(64),
	pubkey: author,
	created_at: 1_700_000_000,
	tags,
})

const advertised = (overrides: { pubkeyTag?: string; mints?: string[][] } = {}): string[][] => {
	const pubkeyTag = overrides.pubkeyTag ?? LOCK_KEY
	const mints = overrides.mints ?? [['mint', MINT, 'sat']]
	return [['pubkey', pubkeyTag], ...mints]
}

const v4vRow = (recipientPubkey: string, allocationBps = '100'): AuctionV4vSplitRowInput => ({
	role: 'v4v',
	recipientPubkey,
	allocationBps,
})

/** A source whose answers the test drives; it records who was asked. */
function fakeSource(answer: (recipientPubkey: string) => Promise<unknown>): {
	source: NutzapInfoSource
	called: string[]
} {
	const called: string[] = []
	const source: NutzapInfoSource = {
		async fetchInfo(recipientPubkey: string) {
			called.push(recipientPubkey)
			// Malformed answers are deliberately cast through the port's shape: the
			// hook, not the type system, is what must catch them.
			return (await answer(recipientPubkey)) as InfoEvent | null
		},
	}
	return { source, called }
}

const qualifiedSource = (info: InfoEvent | null = infoOf(advertised())) => fakeSource(async () => info)

// ---------------------------------------------------------------------------
// The hook, imported after the DOM
// ---------------------------------------------------------------------------

// The hook module transitively loads the app's read seam (`readContext` →
// `sdkNostrIo` → the relay pool), so it is imported after the DOM globals above
// are installed — the same reason every DOM-backed test in this folder does.
// `mock.module` is not involved; the source and the mint read are injected.
let useV4vRecipientQualification: (typeof import('./useV4vRecipientQualification'))['useV4vRecipientQualification']
let canSubmitCreate: (typeof import('./useV4vRecipientQualification'))['canSubmitCreate']
let qualificationOutcome: (typeof import('./useV4vRecipientQualification'))['qualificationOutcome']
let normalizeRecipientPubkey: (typeof import('./useV4vRecipientQualification'))['normalizeRecipientPubkey']
let V4V_QUALIFICATION_FAILURE_TEXT: (typeof import('./useV4vRecipientQualification'))['V4V_QUALIFICATION_FAILURE_TEXT']
let newestInfoEvent: (typeof import('./recipientInfoSource'))['newestInfoEvent']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']

beforeAll(async () => {
	;({
		useV4vRecipientQualification,
		canSubmitCreate,
		qualificationOutcome,
		normalizeRecipientPubkey,
		V4V_QUALIFICATION_FAILURE_TEXT,
	} = await import('./useV4vRecipientQualification'))
	;({ newestInfoEvent } = await import('./recipientInfoSource'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness — the hook, rendered and read through its return value
// ---------------------------------------------------------------------------

let capture: UseV4vRecipientQualificationResult | null = null
let root: Root | null = null
let container: HTMLElement | null = null

interface ProbeProps {
	rows: readonly AuctionV4vSplitRowInput[]
	/** The committed mint. Omitted (or `undefined`) reads it through `readAuctionMintUrl`. */
	mint?: string | null
	readAuctionMintUrl?: () => Promise<string | null>
	source: NutzapInfoSource
}

async function mount(props: ProbeProps): Promise<void> {
	function Probe() {
		capture = useV4vRecipientQualification({
			rows: props.rows,
			// Omitted mint means "the committed mint is MINT" in these tests; a test
			// that exercises the chain read passes `mint: undefined` explicitly, so
			// the real read is never reached.
			auctionMintUrl: 'mint' in props ? props.mint : MINT,
			readAuctionMintUrl: props.readAuctionMintUrl,
			source: props.source,
		})
		return null
	}
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(Probe))
	})
	// Settle mint read → recipient read → re-render without a wall clock.
	for (let turn = 0; turn < 6; turn += 1) {
		await act(async () => {
			await Promise.resolve()
		})
	}
}

beforeEach(() => {
	capture = null
	container = document.createElement('div')
	document.body.appendChild(container)
})

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

// ---------------------------------------------------------------------------
// Pure pieces
// ---------------------------------------------------------------------------

describe('the failure vocabulary', () => {
	test('names every rule refusal and every wiring failure, with no shared template key', () => {
		const reasons: V4vQualificationFailureReason[] = [
			'no-info-event',
			'no-nutzap-pubkey',
			'no-mints',
			'mint-not-committed',
			'unit-unsupported',
			'pubkey-is-identity-key',
			'pubkey-malformed',
			'mint-unavailable',
			'info-unreachable',
			'info-event-malformed',
		]
		for (const reason of reasons) {
			expect(typeof V4V_QUALIFICATION_FAILURE_TEXT[reason]).toBe('string')
			expect(V4V_QUALIFICATION_FAILURE_TEXT[reason].length).toBeGreaterThan(0)
		}
		// The six rule refusals reuse the rule's own words, so the two gates cannot drift.
		expect(V4V_QUALIFICATION_FAILURE_TEXT['mint-not-committed']).toBe(V4V_RECIPIENT_REFUSAL_TEXT['mint-not-committed'])
	})

	test('normalizeRecipientPubkey accepts x-only and the committed 02 form, refuses the rest', () => {
		expect(normalizeRecipientPubkey(RECIPIENT)).toBe(RECIPIENT)
		expect(normalizeRecipientPubkey(`  ${LOCK_KEY.toUpperCase()} `)).toBe(LOCK_KEY)
		expect(normalizeRecipientPubkey('nope')).toBeNull()
		expect(normalizeRecipientPubkey(`03${LOCK_KEY.slice(2)}`)).toBeNull()
	})

	test('qualificationOutcome maps a missing event, a malformed event and a rule refusal to values', () => {
		const refusalReason = (info: unknown): V4vQualificationFailureReason => {
			const outcome = qualificationOutcome({ recipientPubkey: RECIPIENT, mintUrl: MINT, unit: 'sat', info })
			if (outcome.ok) throw new Error('expected a refusal, got a lock key')
			return outcome.reason
		}
		expect(refusalReason(null)).toBe('no-info-event')
		expect(refusalReason({ id: 1 })).toBe('info-event-malformed')
		expect(refusalReason(infoOf([['mint', MINT, 'sat']]))).toBe('no-nutzap-pubkey')
	})

	test('canSubmitCreate is the conjunction of the validator and the qualification', () => {
		expect(canSubmitCreate(0, { canSubmit: true })).toBe(true)
		expect(canSubmitCreate(0, { canSubmit: false })).toBe(false)
		expect(canSubmitCreate(1, { canSubmit: true })).toBe(false)
	})

	test('newestInfoEvent picks the latest 10019 by this author and ignores anything else', () => {
		const eventOf = (overrides: { id: string; created_at: number; kind?: number; pubkey?: string }): Event => ({
			id: overrides.id,
			pubkey: overrides.pubkey ?? RECIPIENT,
			created_at: overrides.created_at,
			kind: overrides.kind ?? 10019,
			tags: advertised(),
			content: '',
			sig: '0'.repeat(128),
		})
		const older = eventOf({ id: 'c'.repeat(64), created_at: 100 })
		const newer = eventOf({ id: 'd'.repeat(64), created_at: 200 })
		const wrongKind = eventOf({ id: 'e'.repeat(64), created_at: 300, kind: 1 })
		const wrongAuthor = eventOf({ id: 'f'.repeat(64), created_at: 400, pubkey: xOnly(new Uint8Array(32).fill(0x22)) })
		const newest = newestInfoEvent([older, newer, wrongKind, wrongAuthor], RECIPIENT)
		expect(newest?.created_at).toBe(200)
		expect(newest?.id).toBe(newer.id)
		expect(newestInfoEvent([wrongKind, wrongAuthor], RECIPIENT)).toBeNull()
	})
})

// ---------------------------------------------------------------------------
// The hook — qualified, refused, pending, untouched
// ---------------------------------------------------------------------------

describe('useV4vRecipientQualification', () => {
	test('a qualified recipient surfaces the committed 02-prefixed lock key', async () => {
		const { source, called } = qualifiedSource()
		await mount({ rows: [v4vRow(RECIPIENT)], source })

		expect(called).toEqual([RECIPIENT])
		expect(capture?.rowState(0)).toEqual({ status: 'qualified', lockKey: LOCK_KEY })
		expect(capture?.canSubmit).toBe(true)
		expect(capture?.pending).toBe(false)
		expect(canSubmitCreate(0, capture as UseV4vRecipientQualificationResult)).toBe(true)
	})

	describe('every refusal is a value with its own sentence', () => {
		const cases: Array<{
			reason: V4vQualificationFailureReason
			info: unknown
			contains: string
		}> = [
			{ reason: 'no-info-event', info: null, contains: V4V_RECIPIENT_REFUSAL_TEXT['no-info-event'] },
			{
				reason: 'no-nutzap-pubkey',
				info: infoOf([['mint', MINT, 'sat']]),
				contains: V4V_RECIPIENT_REFUSAL_TEXT['no-nutzap-pubkey'],
			},
			{ reason: 'no-mints', info: infoOf([['pubkey', LOCK_KEY]]), contains: V4V_RECIPIENT_REFUSAL_TEXT['no-mints'] },
			{
				reason: 'mint-not-committed',
				info: infoOf(advertised({ mints: [['mint', OTHER_MINT, 'sat']] })),
				contains: V4V_RECIPIENT_REFUSAL_TEXT['mint-not-committed'],
			},
			{
				reason: 'unit-unsupported',
				info: infoOf(advertised({ mints: [['mint', MINT, 'usd']] })),
				contains: V4V_RECIPIENT_REFUSAL_TEXT['unit-unsupported'],
			},
			{
				reason: 'pubkey-is-identity-key',
				info: infoOf(advertised({ pubkeyTag: RECIPIENT })),
				contains: V4V_RECIPIENT_REFUSAL_TEXT['pubkey-is-identity-key'],
			},
		]

		for (const fixture of cases) {
			test(`refuses ${fixture.reason}`, async () => {
				const { source } = fakeSource(async () => fixture.info)
				await mount({ rows: [v4vRow(RECIPIENT)], source })

				const state = capture?.rowState(0)
				expect(state?.status).toBe('refused')
				if (state?.status !== 'refused') throw new Error('expected a refusal')
				expect(state.reason).toBe(fixture.reason)
				expect(state.message).toContain(fixture.contains)
				expect(capture?.canSubmit).toBe(false)
				expect(canSubmitCreate(0, capture as UseV4vRecipientQualificationResult)).toBe(false)
			})
		}
	})

	test('a chain-mint read that answers null is the named mint-unavailable refusal', async () => {
		const { source, called } = qualifiedSource()
		await mount({
			rows: [v4vRow(RECIPIENT)],
			mint: undefined,
			readAuctionMintUrl: async () => null,
			source,
		})

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('mint-unavailable')
		expect(called).toEqual([])
	})

	test('a chain-mint read that throws synchronously is the same refusal, not a crash', async () => {
		const { source } = qualifiedSource()
		await mount({
			rows: [v4vRow(RECIPIENT)],
			mint: undefined,
			readAuctionMintUrl: () => {
				throw new Error('read context is not configured')
			},
			source,
		})

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('mint-unavailable')
	})

	test('a source that throws synchronously is a named failure, not a crash', async () => {
		const source: NutzapInfoSource = {
			fetchInfo() {
				throw new Error('the read context is not configured')
			},
		}
		await mount({ rows: [v4vRow(RECIPIENT)], source })

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('info-unreachable')
	})

	test('a source that rejects is a named failure, not a crash', async () => {
		const { source } = fakeSource(async () => {
			throw new Error('all relays refused')
		})
		await mount({ rows: [v4vRow(RECIPIENT)], source })

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('info-unreachable')
		expect(state.message).toBe(V4V_QUALIFICATION_FAILURE_TEXT['info-unreachable'])
		expect(capture?.canSubmit).toBe(false)
	})

	test('a malformed source answer is a named failure', async () => {
		const { source } = fakeSource(async () => ({ id: 'x' }))
		await mount({ rows: [v4vRow(RECIPIENT)], source })

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('info-event-malformed')
	})

	test('an unreadable chain mint refuses by name without asking the source', async () => {
		const { source, called } = qualifiedSource()
		await mount({ rows: [v4vRow(RECIPIENT)], mint: null, source })

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('mint-unavailable')
		expect(called).toEqual([])
		expect(capture?.canSubmit).toBe(false)
	})

	test('a malformed paste refuses by name without asking the source', async () => {
		const { source, called } = qualifiedSource()
		await mount({ rows: [v4vRow('not-a-pubkey')], source })

		const state = capture?.rowState(0)
		expect(state?.status).toBe('refused')
		if (state?.status !== 'refused') throw new Error('expected a refusal')
		expect(state.reason).toBe('pubkey-malformed')
		expect(called).toEqual([])
	})

	test('a pending read holds the gate closed instead of reporting a false refusal', async () => {
		const { source } = fakeSource(() => new Promise<unknown>(() => {}))
		await mount({ rows: [v4vRow(RECIPIENT)], source })

		expect(capture?.rowState(0)).toEqual({ status: 'pending' })
		expect(capture?.pending).toBe(true)
		expect(capture?.canSubmit).toBe(false)
	})

	test('a validator row is not a 10019-qualified recipient and never gates the form', async () => {
		const { source, called } = qualifiedSource()
		await mount({
			rows: [{ role: 'validator', recipientPubkey: RECIPIENT, allocationBps: '100' }],
			source,
		})

		expect(capture?.rowState(0)).toEqual({ status: 'not-applicable' })
		expect(capture?.canSubmit).toBe(true)
		expect(called).toEqual([])
	})

	test('a blank v4v row is the validator’s business, not this gate’s', async () => {
		const { source, called } = qualifiedSource()
		await mount({ rows: [v4vRow('', '')], source })

		expect(capture?.rowState(0)).toEqual({ status: 'not-applicable' })
		expect(capture?.canSubmit).toBe(true)
		expect(called).toEqual([])
	})

	test('duplicate rows for one recipient share a single read', async () => {
		const { source, called } = qualifiedSource()
		await mount({ rows: [v4vRow(RECIPIENT), v4vRow(RECIPIENT)], source })

		expect(called).toEqual([RECIPIENT])
		expect(capture?.rowState(0)).toEqual({ status: 'qualified', lockKey: LOCK_KEY })
		expect(capture?.rowState(1)).toEqual({ status: 'qualified', lockKey: LOCK_KEY })
		expect(capture?.canSubmit).toBe(true)
	})

	test('one unqualified row among qualified ones keeps the gate closed', async () => {
		const other = xOnly(new Uint8Array(32).fill(0x33))
		const { source } = fakeSource(async (recipientPubkey) =>
			recipientPubkey === RECIPIENT ? infoOf(advertised()) : null,
		)
		await mount({ rows: [v4vRow(RECIPIENT), v4vRow(other)], source })

		expect(capture?.rowState(0)).toEqual({ status: 'qualified', lockKey: LOCK_KEY })
		const second = capture?.rowState(1)
		expect(second?.status).toBe('refused')
		expect(capture?.canSubmit).toBe(false)
		expect(canSubmitCreate(0, capture as UseV4vRecipientQualificationResult)).toBe(false)
	})
})