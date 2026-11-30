/**
 * Tip Jar onchain rail on the server (ADR-0062).
 *
 * Lightning tips need no server: they are zaps to the tip npub and their
 * receipts live on relays. Onchain tips need a fresh address each time, so
 * the server holds the tip wallet's account public key (`TIP_JAR_XPUB`, a
 * zpub or xpub; never a private key, never on relays) and hands out the next
 * receive address. It remembers which address went to which tipper and
 * message in `TIP_JAR_FILE`, and reads what each address received from an
 * Esplora API (`TIP_JAR_ESPLORA_URL`, default mempool.space; that host then
 * sees every tip address, so a self-hosted Esplora or electrs is preferred).
 *
 * `TIP_JAR_FILE` must be an absolute path outside the release folder (on the
 * VPS: /home/deployer/reckless-data/tip-jar/onchain.json). Without it the
 * onchain rail stays off: a store inside the release would be wiped by every
 * deploy, and addresses would be handed out again from index 0.
 *
 * Routes answer 404 unless the site has added the plugin in the Workshop.
 *
 * - `GET  /api/tip/status`          whether the onchain rail is set up.
 * - `POST /api/tip/onchain-address` a fresh address. An optional NIP-98
 *   signature names the tipper; without one, or with `anon`, nobody is named.
 *   The body is bound to the signature by the NIP-98 `payload` tag.
 * - `GET  /api/tip/onchain`         paid rows: address, sats, tipper, and the
 *   message only once the owner has approved it. Signed by the owner or tip
 *   key (NIP-98), every message is returned so it can be reviewed.
 * - `POST /api/tip/onchain-approve` owner or tip key only: show or hide one
 *   row's message (`{ address, approve }`), NIP-98 with `payload`.
 *
 * A wallet only looks 20 unused addresses ahead (its gap limit), so the
 * server never keeps more than `MAX_UNFUNDED` unpaid ones. Past that it
 * re-issues the oldest unpaid address, but only one handed out more than
 * `REISSUE_AFTER_S` ago and checked empty, so nobody can take over an
 * address another tipper may still be looking at. Otherwise it answers 503.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative } from 'node:path'
import { isPluginAdded } from '@sdk/config/plugins'
import { parseTipWalletKey, tipAddressAt, type TipWalletKey } from '@sdk/core/tip/onchainAddress'
import { cleanMessage, ONCHAIN_MIN_SATS, TIP_JAR_PLUGIN_ID, type OnchainTipRow } from '@sdk/core/tip/tipJar'
import { getAppSettings } from '../runtime'
import { verifyNip98, type Nip98Options } from './nip98'
import type { BunRoutes } from './types'

export const MAX_UNFUNDED = 15
/** An unpaid address is only handed to someone else after a week. */
export const REISSUE_AFTER_S = 7 * 24 * 3600
/** Most IPs the rate limiter remembers at once. */
const RATE_MAX_KEYS = 10_000
const MAX_BODY_BYTES = 4_096
const CACHE_MS = 60_000
const MAX_AMOUNT_SATS = 100_000_000
/** Per-IP address requests allowed each hour. */
const RATE_PER_HOUR = 20

export interface StoredAddress {
	index: number
	address: string
	tipper: string | null
	message: string
	amount: number | null
	requestedAt: number
	/** The owner approved the message for the public page. */
	approved?: boolean
}

export interface TipJarStore {
	nextIndex: number
	addresses: StoredAddress[]
}

export interface AddressFunds {
	sats: number
	pendingSats: number
	confirmedAt: number | null
}

export type FundsReader = (address: string) => Promise<AddressFunds>

export interface TipJarDeps {
	isAdded?: () => boolean
	xpub?: () => string | undefined
	/** Absolute store path, or null when not configured (onchain stays off). */
	file?: () => string | null
	funds?: FundsReader
	now?: () => number
	verify?: Nip98Options['verify']
	/** Keys allowed to review and approve messages: the owner and the tip key. */
	admins?: () => string[]
	/** Where address lookups go, shown to the owner. */
	esploraHost?: () => string
}

const DEFAULT_ESPLORA = 'https://mempool.space/api'

/** `TIP_JAR_FILE` when it is an absolute path, else null. */
export function tipJarFileFromEnv(value = process.env.TIP_JAR_FILE): string | null {
	const path = value?.trim()
	if (!path) return null
	if (!isAbsolute(path)) {
		console.warn('tip-jar: TIP_JAR_FILE must be an absolute path outside the release folder; onchain tips stay off')
		return null
	}
	const rel = relative(process.cwd(), path)
	if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
		console.warn(
			`tip-jar: TIP_JAR_FILE ${path} is inside the app folder; a deploy may replace it. Use /home/deployer/reckless-data/tip-jar/onchain.json`,
		)
	}
	return path
}

function readStore(file: string): TipJarStore {
	if (!existsSync(file)) return { nextIndex: 0, addresses: [] }
	try {
		const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<TipJarStore>
		const addresses = Array.isArray(raw.addresses) ? raw.addresses.filter((a) => a && typeof a.address === 'string') : []
		const nextIndex = Number.isInteger(raw.nextIndex) && raw.nextIndex! >= 0 ? raw.nextIndex! : addresses.length
		return { nextIndex, addresses }
	} catch {
		return { nextIndex: 0, addresses: [] }
	}
}

function writeStore(file: string, store: TipJarStore): void {
	mkdirSync(dirname(file), { recursive: true })
	const tmp = `${file}.tmp`
	writeFileSync(tmp, JSON.stringify(store, null, '\t'), { mode: 0o600 })
	renameSync(tmp, file)
}

/** Esplora: confirmed and mempool totals, and the first confirmed block time. */
export function esploraFunds(base = process.env.TIP_JAR_ESPLORA_URL || DEFAULT_ESPLORA): FundsReader {
	const root = base.replace(/\/+$/, '')
	return async (address) => {
		const signal = AbortSignal.timeout(8_000)
		const stats = (await (await fetch(`${root}/address/${address}`, { signal })).json()) as {
			chain_stats?: { funded_txo_sum?: number }
			mempool_stats?: { funded_txo_sum?: number }
		}
		const sats = Math.max(0, stats.chain_stats?.funded_txo_sum ?? 0)
		const pendingSats = Math.max(0, stats.mempool_stats?.funded_txo_sum ?? 0)
		let confirmedAt: number | null = null
		if (sats > 0) {
			const txs = (await (await fetch(`${root}/address/${address}/txs`, { signal })).json()) as Array<{
				status?: { confirmed?: boolean; block_time?: number }
			}>
			const times = txs.filter((tx) => tx.status?.confirmed && tx.status.block_time).map((tx) => tx.status!.block_time!)
			confirmedAt = times.length ? Math.min(...times) : null
		}
		return { sats, pendingSats, confirmedAt }
	}
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

function clientIp(request: Request): string {
	return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'local'
}

export function buildTipJarRoutes(deps: TipJarDeps = {}): BunRoutes {
	const isAdded = deps.isAdded ?? (() => isPluginAdded(getAppSettings(), TIP_JAR_PLUGIN_ID))
	const xpub = deps.xpub ?? (() => process.env.TIP_JAR_XPUB)
	const file = deps.file ?? (() => tipJarFileFromEnv())
	const funds = deps.funds ?? esploraFunds()
	const now = deps.now ?? (() => Date.now())
	const admins =
		deps.admins ??
		(() => {
			const settings = getAppSettings()
			return [settings?.ownerPk, settings?.tipJar?.pubkey].filter((k): k is string => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k))
		})
	const esploraHost =
		deps.esploraHost ??
		(() => {
			try {
				return new URL(process.env.TIP_JAR_ESPLORA_URL || DEFAULT_ESPLORA).host
			} catch {
				return 'unknown'
			}
		})
	const verifyOpts = (body?: string): Nip98Options => ({ verify: deps.verify, ...(body !== undefined ? { body } : {}) })

	const cache = new Map<string, { at: number; value: AddressFunds }>()
	const rate = new Map<string, number[]>()
	let walletFor: { key: string; wallet: TipWalletKey | null } | null = null
	let queue: Promise<unknown> = Promise.resolve()
	/** Address issuing reads and writes the store; one at a time. */
	const serial = <T>(fn: () => Promise<T>): Promise<T> => {
		const run = queue.then(fn, fn)
		queue = run.catch(() => undefined)
		return run
	}

	const wallet = (): TipWalletKey | null => {
		const key = xpub()?.trim() ?? ''
		if (walletFor?.key === key) return walletFor.wallet
		let parsed: TipWalletKey | null = null
		if (key) {
			try {
				parsed = parseTipWalletKey(key)
			} catch (error) {
				console.warn(`tip-jar: TIP_JAR_XPUB is not usable: ${(error as Error).message}`)
			}
		}
		walletFor = { key, wallet: parsed }
		return parsed
	}

	const fundsOf = async (address: string, fresh = false): Promise<AddressFunds | null> => {
		const hit = cache.get(address)
		if (!fresh && hit && now() - hit.at < CACHE_MS) return hit.value
		try {
			const value = await funds(address)
			cache.set(address, { at: now(), value })
			return value
		} catch {
			return hit?.value ?? null
		}
	}

	let lastSweep = 0
	const limited = (request: Request): boolean => {
		const ip = clientIp(request)
		const hourAgo = now() - 3_600_000
		// Forget IPs with no hits in the last hour, at most once a minute.
		if (now() - lastSweep > 60_000 || rate.size >= RATE_MAX_KEYS) {
			lastSweep = now()
			for (const [key, times] of rate) if (!times.some((t) => t > hourAgo)) rate.delete(key)
			// Still full: drop the oldest entries (Map keeps insertion order).
			while (rate.size >= RATE_MAX_KEYS) rate.delete(rate.keys().next().value as string)
		}
		const hits = (rate.get(ip) ?? []).filter((t) => t > hourAgo)
		if (hits.length >= RATE_PER_HOUR) return true
		hits.push(now())
		rate.delete(ip)
		rate.set(ip, hits)
		return false
	}

	/** Who signed, when the caller is the owner or the tip key; else null. */
	const adminOf = (request: Request, body?: string): string | null => {
		if (!request.headers.get('authorization')) return null
		const auth = verifyNip98(request, verifyOpts(body))
		return auth.ok && admins().includes(auth.pubkey) ? auth.pubkey : null
	}

	const readBody = async (request: Request): Promise<string> => {
		const text = await request.text()
		if (text.length > MAX_BODY_BYTES) throw new Error('too-large')
		return text
	}

	return {
		'/api/tip/status': {
			GET: () => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const w = file() ? wallet() : null
				return json({
					onchain: !!w,
					network: w ? (w.hrp === 'bc' ? 'mainnet' : 'testnet') : null,
					lookups: w ? esploraHost() : null,
				})
			},
		},
		'/api/tip/onchain-address': {
			POST: async (request) => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const path = file()
				const w = path ? wallet() : null
				if (!path || !w) return json({ error: 'onchain-not-set-up' }, 503)
				if (limited(request)) return json({ error: 'slow-down' }, 429)
				let raw: string
				try {
					raw = await readBody(request)
				} catch {
					return json({ error: 'too-large' }, 413)
				}
				let body: { amount?: unknown; message?: unknown; anon?: unknown }
				try {
					body = (JSON.parse(raw) ?? {}) as typeof body
				} catch {
					body = {}
				}
				const amount =
					typeof body.amount === 'number' && Number.isInteger(body.amount) && body.amount > 0 && body.amount <= MAX_AMOUNT_SATS
						? body.amount
						: null
				if (amount !== null && amount < ONCHAIN_MIN_SATS) return json({ error: 'below-minimum', minimum: ONCHAIN_MIN_SATS }, 400)
				const message = typeof body.message === 'string' ? cleanMessage(body.message) : ''
				const anonymous = body.anon === true
				const auth = anonymous || !request.headers.get('authorization') ? null : verifyNip98(request, verifyOpts(raw))
				if (auth && !auth.ok) return json({ error: auth.reason }, 401)
				const tipper = auth?.ok ? auth.pubkey : null

				return serial(async () => {
					const store = readStore(path)
					const stamp = Math.floor(now() / 1000)
					const unfunded: StoredAddress[] = []
					for (const row of store.addresses) {
						const f = cache.get(row.address)?.value
						if (!f || (f.sats === 0 && f.pendingSats === 0)) unfunded.push(row)
					}
					let row: StoredAddress | null = null
					if (unfunded.length >= MAX_UNFUNDED) {
						// Re-issue the oldest unpaid address, only once it is a week old and a fresh look says it is still empty.
						const stale = unfunded.filter((a) => stamp - a.requestedAt >= REISSUE_AFTER_S)
						for (const candidate of stale.sort((a, b) => a.requestedAt - b.requestedAt)) {
							const f = await fundsOf(candidate.address, true)
							if (f && f.sats === 0 && f.pendingSats === 0) {
								row = candidate
								break
							}
						}
						if (!row) return json({ error: 'try-later' }, 503)
						Object.assign(row, { tipper, message, amount, requestedAt: stamp, approved: false })
					} else {
						const index = store.nextIndex
						row = { index, address: tipAddressAt(w, index), tipper, message, amount, requestedAt: stamp }
						store.addresses.push(row)
						store.nextIndex = index + 1
					}
					writeStore(path, store)
					cache.set(row.address, { at: now(), value: { sats: 0, pendingSats: 0, confirmedAt: null } })
					const uri = `bitcoin:${row.address}${amount ? `?amount=${(amount / 1e8).toFixed(8).replace(/\.?0+$/, '')}` : ''}`
					return json({ address: row.address, uri, tipper, amount })
				})
			},
		},
		'/api/tip/onchain': {
			GET: async (request) => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const path = file()
				if (!path) return json({ rows: [] })
				// The owner or tip key sees held messages so it can review them; everyone else only approved ones.
				const reviewer = adminOf(request)
				const store = readStore(path)
				const rows: OnchainTipRow[] = []
				for (const row of store.addresses) {
					const f = await fundsOf(row.address)
					if (!f || (f.sats === 0 && f.pendingSats === 0)) continue
					rows.push({
						address: row.address,
						sats: f.sats,
						pendingSats: f.pendingSats,
						tipper: row.tipper,
						message: reviewer || row.approved ? row.message : '',
						messageHeld: !!row.message && !row.approved,
						requestedAt: row.requestedAt,
						confirmedAt: f.confirmedAt,
					})
				}
				return json({ rows })
			},
		},
		'/api/tip/onchain-approve': {
			POST: async (request) => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const path = file()
				if (!path) return json({ error: 'onchain-not-set-up' }, 503)
				let raw: string
				try {
					raw = await readBody(request)
				} catch {
					return json({ error: 'too-large' }, 413)
				}
				if (!adminOf(request, raw)) return json({ error: 'forbidden' }, 403)
				let body: { address?: unknown; approve?: unknown }
				try {
					body = (JSON.parse(raw) ?? {}) as typeof body
				} catch {
					return json({ error: 'bad-body' }, 400)
				}
				if (typeof body.address !== 'string' || typeof body.approve !== 'boolean') return json({ error: 'bad-body' }, 400)
				const { address, approve } = body as { address: string; approve: boolean }
				return serial(async () => {
					const store = readStore(path)
					const row = store.addresses.find((a) => a.address === address)
					if (!row) return json({ error: 'not-found' }, 404)
					row.approved = approve
					writeStore(path, store)
					return json({ address, approved: approve })
				})
			},
		},
	}
}
