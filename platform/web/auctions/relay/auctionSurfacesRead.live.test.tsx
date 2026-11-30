/**
 * `auctionSurfacesRead.live.test.tsx` — the React seam's `live` / `enabled`
 * options.
 *
 * The collector's live behaviour is pinned in `auctionSurfacesRead.test.ts`; what
 * this file pins is the **plumbing** the per-user surfaces now depend on: the
 * `/bids`, `/purchases` and seller-list hooks pass `live: true`, so the read must
 * reopen after each cycle instead of ending at its first caught-up marker — and a
 * surface that selected the lots index passes `enabled: false`, so the hook dials
 * nothing at all.
 *
 * The relay read is faked (`createWebArenaAuctionRead` is mocked) and counts how
 * many cycles it was asked for, which is exactly the difference the options make.
 * A DOM is installed because the reopen only happens across a real effect's
 * lifetime.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { useArenaSurfacesRead, type ArenaSurfacesReadHookOptions } from './auctionSurfacesRead'

// ---------------------------------------------------------------------------
// The relay read is faked before the hook module is evaluated.
// ---------------------------------------------------------------------------

const HEALTH = {
	relays: ['wss://relay.test'],
	eose: ['wss://relay.test'],
	answered: ['wss://relay.test'],
	refused: [],
	unreachable: [],
	pending: [],
	failed: [],
	noRelaysReachable: false,
	empty: true,
	aborted: false,
}

let eventsCalls = 0
let readsOpened = 0

mock.module('@platform/web/auctions/relay/arenaAuctionRead', () => ({
	createWebArenaAuctionRead: () => {
		readsOpened += 1
		return {
			// One cycle: a single caught-up marker, then the stream ends.
			events: async function* () {
				eventsCalls += 1
				yield { type: 'boundary', health: HEALTH }
			},
			missingCreateAdmissions: async () => ({ events: [], refusals: [] }),
			close: () => {},
		}
	},
}))

mock.module('@platform/web/readContext', () => ({
	getReadContext: () => ({ store: {} }),
}))

mock.module('@platform/web/sdkNostrIo', () => ({
	webRelayPolicy: () => ['wss://relay.test'],
}))

// ---------------------------------------------------------------------------
// A DOM for the effects to run in (pattern from `SellerAuctionsListHost.test.tsx`).
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

/** `happy-dom` is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'
const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }
const win = new Window({ url: 'http://localhost/' })
const domGlobals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []
domGlobals.IS_REACT_ACT_ENVIRONMENT = true
for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(win, key), configurable: true, writable: true })
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}
const doc = domGlobals.document as Document

afterAll(() => {
	for (const key of installedGlobals) delete domGlobals[key]
	delete domGlobals.IS_REACT_ACT_ENVIRONMENT
})

// `react-dom/client` needs the DOM `happy-dom` installed above; a static import
// would be evaluated before it (the repo's own pattern, `SellerAuctionsListHost.test.tsx:300`).
const { createRoot } = await import('react-dom/client')

let options: ArenaSurfacesReadHookOptions = {}
let container: HTMLElement
let root: Root

/** A real pause: the live read's reopen is gated on wall time, not on a tick. */
function delay(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>()
	setTimeout(resolve, ms)
	return promise
}

function Probe() {
	const read = useArenaSurfacesRead(options)
	return createElement('span', { 'data-testid': 'state' }, read.status)
}

/** Poll until `predicate` holds, with a bound so a hang is a failure. */
async function when(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
	const started = Date.now()
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the read')
		await delay(20)
	}
}

beforeEach(() => {
	eventsCalls = 0
	readsOpened = 0
	options = {}
	doc.body.innerHTML = ''
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	void act(() => root.unmount())
})

describe('useArenaSurfacesRead options', () => {
	test('default: one cycle, then the read ends at its caught-up marker', async () => {
		await act(async () => {
			root.render(createElement(Probe))
		})
		await act(async () => {
			await when(() => eventsCalls >= 1)
		})
		// Past the live cycle floor: a one-shot read must not have reopened.
		await act(async () => {
			await delay(1200)
		})
		expect(eventsCalls).toBe(1)
		expect(readsOpened).toBe(1)
	})

	test('live: the read reopens after its cycle ends', async () => {
		options = { live: true }
		await act(async () => {
			root.render(createElement(Probe))
		})
		// The first cycle ends immediately; the live read waits out the cycle floor
		// and reopens, which is the whole difference `live` makes.
		await act(async () => {
			await when(() => eventsCalls >= 2)
		})
		expect(eventsCalls).toBeGreaterThanOrEqual(2)
		expect(readsOpened).toBe(1)
	})

	test('enabled: false opens no read at all', async () => {
		options = { enabled: false }
		await act(async () => {
			root.render(createElement(Probe))
		})
		await act(async () => {
			await delay(1200)
		})
		expect(eventsCalls).toBe(0)
		expect(readsOpened).toBe(0)
		expect(container.textContent).toBe('loading')
	})
})
