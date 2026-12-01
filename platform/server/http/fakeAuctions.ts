/**
 * Fake Auctions on the server (ADR-0078).
 *
 * The owner or an admin picks how many fake-sats lots to run, which durations
 * to mix and over what time span (platform/extensions/fake-auctions/plan.ts).
 * An Arena lot starts the moment it is published, so the server keeps the
 * schedule and publishes each lot when it is due; nobody has to keep a tab
 * open.
 *
 * - Lots are signed by a throwaway seller key the plugin makes on first use
 *   and keeps in its own file. It is never the app key or anyone's own key.
 * - Lots go to this site's own relay (`APP_RELAY_URL`) and nowhere else.
 * - The photos ship with the plugin and are served from this site at
 *   `/plugins/fake-auctions/<slug>.jpg`.
 * - The schedule lives in `FAKE_AUCTIONS_FILE` (default
 *   `~/.plebeian/fake-auctions.json`, outside the release folder), so a
 *   deploy or restart picks up where it left off. A lot that fell due while
 *   the server was down is published late if it is under 10 minutes late,
 *   otherwise skipped.
 * - Stop cancels every lot not yet published. A published lot runs to its end:
 *   the chain has it.
 *
 * Routes answer 404 unless the site has added the plugin, and need an admin's
 * NIP-98 signature or the 30-minute session cookie it starts (adminSession.ts).
 *
 * - `GET  /api/admin/fake-auctions`        runs, seller key, relay.
 * - `POST /api/admin/fake-auctions/start`  `{ count, durations, spanSec }`.
 * - `POST /api/admin/fake-auctions/stop`   cancels what has not started.
 * - `GET  /plugins/fake-auctions/:file`    a lot photo (public).
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { file } from 'bun'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure'
import { Relay } from 'nostr-tools/relay'
import { bytesToHex, hexToBytes } from 'nostr-tools/utils'
import { isPluginAdded } from '@sdk/config/plugins'
import { buildArenaCreateDraft } from '@sdk/commerce/auctions/arena/arenaAuctionCreate'
import { selectNewestArenaParams, type ArenaParamsEventLike } from '@sdk/commerce/auctions/arena/arenaParams'
import { ARENA_AUCTION_CREATE_KIND, ARENA_PARAMS_KIND } from '@sdk/commerce/auctions/constants'
import { FAKE_AUCTIONS_PLUGIN_ID } from '../../extensions/fake-auctions/manifest'
import {
	buildPlan,
	parseSettings,
	runId,
	type FakeAuctionSettings,
	type PlannedLot,
	type Random,
} from '../../extensions/fake-auctions/plan'
import { FAKE_LOT_ITEMS } from '../../extensions/fake-auctions/lots'
import { getEventHandler } from '../EventHandler'
import { getAppSettings, isEventHandlerReady, RELAY_URL } from '../runtime'
import { clearSessionCookie, createAdminSessions, SESSION_HEADER, sessionCookie, sessionToken, type AdminSessions } from './adminSession'
import { verifyNip98 } from './nip98'
import type { BunRoutes } from './types'

export const FAKE_AUCTIONS_API = '/api/admin/fake-auctions'
export const FAKE_AUCTIONS_IMAGE_PATH = '/plugins/fake-auctions'
/** The seller name every fake lot carries. */
export const FAKE_SELLER_NAME = 'Reckless Merch Lab'
/** How often the scheduler looks for due lots. */
export const TICK_MS = 5_000
/** A lot more than this late (the server was down) is skipped, not published. */
export const LATE_LIMIT_SEC = 600
/** Runs kept in the file; older ones are dropped. */
export const MAX_RUNS = 10
/** Lots waiting across all runs; a start that would pass this is refused. */
export const MAX_PENDING = 300
const MAX_BODY_BYTES = 1_024
const PARAMS_CACHE_MS = 10 * 60_000

export type LotStatus = 'pending' | 'live' | 'failed' | 'skipped' | 'cancelled'

export interface StoredLot extends PlannedLot {
	status: LotStatus
	eventId?: string
	publishedAt?: number
	error?: string
}

export interface StoredRun {
	id: string
	createdAt: number
	createdBy: string
	settings: FakeAuctionSettings
	/** The site's own address, for the photo URLs. */
	imageBase: string
	lots: StoredLot[]
}

export interface FakeAuctionStore {
	version: 1
	/** The throwaway seller key, hex. */
	sellerSecret: string
	profilePublished?: boolean
	runs: StoredRun[]
}

export function fakeAuctionsFile(): string {
	return process.env.FAKE_AUCTIONS_FILE || join(homedir(), '.plebeian', 'fake-auctions.json')
}

/** Reads the store, making a new seller key if there is none yet. */
export function readStore(path: string): FakeAuctionStore {
	try {
		if (existsSync(path)) {
			const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<FakeAuctionStore>
			if (raw && typeof raw.sellerSecret === 'string' && /^[0-9a-f]{64}$/.test(raw.sellerSecret) && Array.isArray(raw.runs)) {
				return { version: 1, sellerSecret: raw.sellerSecret, profilePublished: raw.profilePublished === true, runs: raw.runs }
			}
		}
	} catch {
		// A broken file is replaced below; it only ever holds test lots.
	}
	return { version: 1, sellerSecret: bytesToHex(generateSecretKey()), runs: [] }
}

/** Writes the store atomically, readable by the app user only (it holds the seller key). */
export function writeStore(path: string, store: FakeAuctionStore): void {
	mkdirSync(dirname(path), { recursive: true })
	const tmp = `${path}.${process.pid}.tmp`
	try {
		writeFileSync(tmp, `${JSON.stringify(store)}\n`, { mode: 0o600 })
		chmodSync(tmp, 0o600)
		renameSync(tmp, path)
	} catch (error) {
		rmSync(tmp, { force: true })
		throw error
	}
}

/** Publishes one signed event to the site's relay; resolves when the relay accepts it. */
export type Publisher = (event: Event) => Promise<void>
/** The chain's mint, read from the newest kind-1448 params on the site's relay. */
export type MintReader = () => Promise<string | null>

const relayPublisher =
	(relayUrl: string): Publisher =>
	async (event) => {
		const relay = await Relay.connect(relayUrl)
		try {
			await relay.publish(event)
		} finally {
			relay.close()
		}
	}

const relayMintReader = (relayUrl: string): MintReader => {
	let cached: { at: number; mint: string | null } | null = null
	return async () => {
		if (cached && Date.now() - cached.at < PARAMS_CACHE_MS && cached.mint) return cached.mint
		const relay = await Relay.connect(relayUrl)
		const events: ArenaParamsEventLike[] = []
		try {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 8_000)
				const sub = relay.subscribe([{ kinds: [ARENA_PARAMS_KIND], limit: 20 }], {
					onevent: (e) => events.push(e as ArenaParamsEventLike),
					oneose: () => {
						clearTimeout(timer)
						sub.close()
						resolve()
					},
				})
			})
		} finally {
			relay.close()
		}
		const mint = selectNewestArenaParams(events).params?.terms.mint_url ?? null
		cached = { at: Date.now(), mint }
		return mint
	}
}

/** The signed kind-1440 create for one planned lot. Throws if the lot breaks the create rules. */
export function signLot(
	lot: PlannedLot,
	secret: Uint8Array,
	opts: { mintUrl: string; relayUrl: string; imageBase: string; now: number },
): Event {
	const sellerPubkey = getPublicKey(secret)
	const draft = buildArenaCreateDraft(
		{
			auctionId: lot.d,
			title: lot.title,
			description: lot.description,
			imageUrl: `${opts.imageBase}${FAKE_AUCTIONS_IMAGE_PATH}/${lot.slug}.jpg`,
			category: lot.category,
			name: FAKE_SELLER_NAME,
			startPrice: lot.startPrice,
			minIncrement: lot.minIncrement,
			mode: 'fixed',
			windowSec: 0,
			durationSec: lot.durationSec,
			v4vSplit: [],
		},
		// The seller wallet is the seller key itself: fake sats nobody collects.
		{ sellerPubkey, sellerWallet: `02${sellerPubkey}`, mintUrl: opts.mintUrl, relays: [opts.relayUrl] },
	)
	return finalizeEvent({ kind: ARENA_AUCTION_CREATE_KIND, created_at: opts.now, tags: draft.tags, content: draft.contentJson }, secret)
}

export function profileEvent(secret: Uint8Array, imageBase: string, now: number): Event {
	return finalizeEvent(
		{
			kind: 0,
			created_at: now,
			tags: [],
			content: JSON.stringify({
				name: FAKE_SELLER_NAME,
				about: 'Fake-sats test lots from the Fake Auctions plugin. Nothing here is real.',
				picture: `${imageBase}${FAKE_AUCTIONS_IMAGE_PATH}/laser-gnome.jpg`,
			}),
		},
		secret,
	)
}

export interface FakeAuctionDeps {
	path?: () => string
	now?: () => number
	random?: Random
	relayUrl?: () => string | undefined
	publish?: Publisher
	readMint?: MintReader
	isAdded?: () => boolean
	isAdmin?: (pubkey: string) => boolean
	siteUrl?: () => string | undefined
	verify?: Parameters<typeof verifyNip98>[1]
	sessions?: AdminSessions
	/** Start the background timer (off in tests, which call `tick` themselves). */
	autoStart?: boolean
}

export interface FakeAuctionService {
	routes: BunRoutes
	/** Publishes every lot that is due. Resolves when this pass is done. */
	tick(): Promise<void>
	stop(): void
}

function defaultIsAdmin(pubkey: string): boolean {
	return isEventHandlerReady() && getEventHandler().isAdmin(pubkey)
}

/** The site's own https address: its settings, else the request's host. */
export function siteOrigin(siteUrl: string | undefined, request: Request): string | null {
	for (const value of [siteUrl, `https://${request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? ''}`]) {
		if (!value) continue
		try {
			const url = new URL(value)
			if (url.protocol === 'https:' && url.hostname) return url.origin
			if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return url.origin
		} catch {
			// next
		}
	}
	return null
}

async function readBody(request: Request): Promise<string | null> {
	const text = await request.text().catch(() => null)
	if (text === null || text.length > MAX_BODY_BYTES) return null
	return text
}

const IMAGE_FILE = /^([a-z0-9-]{1,40})\.jpg$/
const IMAGE_SLUGS = new Set(FAKE_LOT_ITEMS.map((item) => item.slug))
const IMAGE_DIR = join(import.meta.dir, '../../extensions/fake-auctions/images')

export async function serveFakeLotImage(name: string): Promise<Response> {
	const match = IMAGE_FILE.exec(name)
	if (!match || !IMAGE_SLUGS.has(match[1])) return new Response('Not found', { status: 404 })
	const f = file(join(IMAGE_DIR, name))
	if (!(await f.exists())) return new Response('Not found', { status: 404 })
	return new Response(f, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=604800, immutable' } })
}

export function createFakeAuctionService(deps: FakeAuctionDeps = {}): FakeAuctionService {
	const path = deps.path ?? fakeAuctionsFile
	const now = deps.now ?? (() => Math.floor(Date.now() / 1000))
	const random = deps.random ?? Math.random
	const relayUrl = deps.relayUrl ?? (() => RELAY_URL)
	const isAdded = deps.isAdded ?? (() => isPluginAdded(getAppSettings(), FAKE_AUCTIONS_PLUGIN_ID))
	const isAdmin = deps.isAdmin ?? defaultIsAdmin
	const siteUrl = deps.siteUrl ?? (() => getAppSettings()?.siteUrl)
	const sessions = deps.sessions ?? createAdminSessions()
	let publish = deps.publish
	let readMint = deps.readMint
	const publisherFor = (url: string) => (publish ??= relayPublisher(url))
	const mintFor = (url: string) => (readMint ??= relayMintReader(url))

	let store: FakeAuctionStore | null = null
	const load = () => (store ??= readStore(path()))
	const save = () => {
		if (store) writeStore(path(), store)
	}

	let busy = false
	const tick = async () => {
		if (busy) return
		const s = load()
		const due = s.runs.flatMap((run) =>
			run.lots.filter((lot) => lot.status === 'pending' && lot.startAt <= now()).map((lot) => ({ run, lot })),
		)
		if (due.length === 0 || !isAdded()) return
		busy = true
		try {
			const url = relayUrl()
			const secret = hexToBytes(s.sellerSecret)
			let mintUrl: string | null = null
			let mintError: string | null = null
			if (url) {
				try {
					mintUrl = await mintFor(url)()
					if (!mintUrl) mintError = 'No auction chain on this relay yet (no kind 1448 params).'
				} catch (error) {
					mintError = `Could not read the chain's params: ${error instanceof Error ? error.message : String(error)}`
				}
			}
			for (const { run, lot } of due) {
				const t = now()
				if (t - lot.startAt > LATE_LIMIT_SEC) {
					Object.assign(lot, { status: 'skipped', error: 'The server was offline when this lot was due.' })
					continue
				}
				if (!url) {
					Object.assign(lot, { status: 'failed', error: 'This site has no relay set (APP_RELAY_URL).' })
					continue
				}
				if (!mintUrl) {
					// Try again next tick; it becomes "skipped" once it is too late.
					lot.error = mintError ?? undefined
					continue
				}
				try {
					if (!s.profilePublished) {
						await publisherFor(url)(profileEvent(secret, run.imageBase, t))
						s.profilePublished = true
					}
					const event = signLot(lot, secret, { mintUrl, relayUrl: url, imageBase: run.imageBase, now: t })
					await publisherFor(url)(event)
					Object.assign(lot, { status: 'live', eventId: event.id, publishedAt: t, error: undefined })
				} catch (error) {
					Object.assign(lot, { status: 'failed', error: (error instanceof Error ? error.message : String(error)).slice(0, 200) })
				}
				save()
			}
			save()
		} finally {
			busy = false
		}
	}

	const timer = deps.autoStart === false ? null : setInterval(() => void tick().catch((e) => console.warn('[fake-auctions]', e)), TICK_MS)
	;(timer as { unref?: () => void } | null)?.unref?.()

	type Guarded = { ok: true; pubkey: string; setCookie?: string } | { ok: false; response: Response }
	const withCookie = (response: Response, cookie: string | undefined) => {
		if (cookie) response.headers.append('set-cookie', cookie)
		return response
	}
	const guard = (request: Request, body?: string): Guarded => {
		const deny = (status: number, error: string, cookie?: string): Guarded => ({
			ok: false,
			response: withCookie(Response.json({ error }, { status }), cookie),
		})
		if (!isAdded()) return deny(404, 'plugin-not-added')
		const token = sessionToken(request)
		const cookieOk = request.method === 'GET' || request.headers.get(SESSION_HEADER) === '1'
		const fromCookie = cookieOk ? sessions.lookup(token) : null
		if (fromCookie) {
			if (isAdmin(fromCookie)) return { ok: true, pubkey: fromCookie }
			sessions.revoke(token)
			return deny(403, 'not-admin', clearSessionCookie(request, FAKE_AUCTIONS_API))
		}
		const auth = verifyNip98(request, { ...deps.verify, body })
		if (!auth.ok) return deny(401, auth.reason)
		if (!isAdmin(auth.pubkey)) return deny(403, 'not-admin')
		return { ok: true, pubkey: auth.pubkey, setCookie: sessionCookie(sessions.issue(auth.pubkey), request, undefined, FAKE_AUCTIONS_API) }
	}

	const status = () => {
		const s = load()
		return {
			sellerPubkey: getPublicKey(hexToBytes(s.sellerSecret)),
			relay: relayUrl() ?? null,
			runs: [...s.runs].reverse(),
			now: now(),
		}
	}
	const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, { ...init, headers: { 'cache-control': 'no-store' } })

	const routes: BunRoutes = {
		[FAKE_AUCTIONS_API]: {
			GET: (request: Request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				return withCookie(json(status()), auth.setCookie)
			},
		},
		[`${FAKE_AUCTIONS_API}/start`]: {
			POST: async (request: Request) => {
				const raw = await readBody(request)
				if (raw === null) return json({ error: 'bad-body' }, { status: 400 })
				const auth = guard(request, raw)
				if (!auth.ok) return auth.response
				let body: unknown
				try {
					body = JSON.parse(raw)
				} catch {
					return withCookie(json({ error: 'Settings are missing.' }, { status: 400 }), auth.setCookie)
				}
				const parsed = parseSettings(body)
				if (!parsed.ok) return withCookie(json({ error: parsed.error }, { status: 400 }), auth.setCookie)
				const imageBase = siteOrigin(siteUrl(), request)
				if (!imageBase)
					return withCookie(json({ error: 'This site has no https address for the lot photos.' }, { status: 400 }), auth.setCookie)
				const s = load()
				const pending = s.runs.reduce((n, run) => n + run.lots.filter((lot) => lot.status === 'pending').length, 0)
				if (pending + parsed.settings.count > MAX_PENDING) {
					return withCookie(
						json({ error: `At most ${MAX_PENDING} lots can wait at once. Stop the current run first.` }, { status: 409 }),
						auth.setCookie,
					)
				}
				const t = now()
				const lots = buildPlan(parsed.settings, t, random).map((lot): StoredLot => ({ ...lot, status: 'pending' }))
				s.runs.push({ id: runId(t), createdAt: t, createdBy: auth.pubkey, settings: parsed.settings, imageBase, lots })
				s.runs = s.runs.slice(-MAX_RUNS)
				try {
					save()
				} catch {
					return withCookie(json({ error: 'cannot-save' }, { status: 500 }), auth.setCookie)
				}
				void tick().catch((e) => console.warn('[fake-auctions]', e))
				return withCookie(json(status(), { status: 201 }), auth.setCookie)
			},
		},
		[`${FAKE_AUCTIONS_API}/stop`]: {
			POST: (request: Request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				const s = load()
				for (const run of s.runs) for (const lot of run.lots) if (lot.status === 'pending') lot.status = 'cancelled'
				try {
					save()
				} catch {
					return withCookie(json({ error: 'cannot-save' }, { status: 500 }), auth.setCookie)
				}
				return withCookie(json(status()), auth.setCookie)
			},
		},
		[`${FAKE_AUCTIONS_IMAGE_PATH}/:file`]: (request: Request & { params?: Record<string, string> }) =>
			serveFakeLotImage(request.params?.file ?? ''),
	}

	return {
		routes,
		tick,
		stop: () => {
			if (timer) clearInterval(timer)
		},
	}
}

/** The server's routes; the scheduler starts with them. */
export function buildFakeAuctionRoutes(deps: FakeAuctionDeps = {}): BunRoutes {
	return createFakeAuctionService(deps).routes
}
