/**
 * Tip Jar onchain rail on the server (ADR-0061).
 *
 * Lightning tips need no server: they are zaps to the tip npub and their
 * receipts live on relays. Onchain tips need a fresh address each time, so
 * the server holds the tip wallet's account public key (`TIP_JAR_XPUB`, a
 * zpub or xpub; never a private key, never on relays) and hands out the next
 * receive address. It remembers which address went to which tipper and
 * message in `TIP_JAR_FILE`, and reads what each address received from an
 * Esplora API (`TIP_JAR_ESPLORA_URL`, default mempool.space).
 *
 * Routes answer 404 unless the site has added the plugin in the Workshop.
 *
 * - `GET  /api/tip/status`          whether the onchain rail is set up.
 * - `POST /api/tip/onchain-address` a fresh address. An optional NIP-98
 *   signature names the tipper; without one, or with `anon`, nobody is named.
 * - `GET  /api/tip/onchain`         public rows: address, sats, tipper, message.
 *
 * A wallet only looks 20 unused addresses ahead, so the server never keeps
 * more than `MAX_UNFUNDED` unpaid ones: past that it re-issues the oldest
 * unpaid address (checked empty first) instead of deriving a new one.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isPluginAdded } from '@sdk/config/plugins'
import { parseTipWalletKey, tipAddressAt, type TipWalletKey } from '@sdk/core/tip/onchainAddress'
import { cleanMessage, TIP_JAR_PLUGIN_ID, type OnchainTipRow } from '@sdk/core/tip/tipJar'
import { getAppSettings } from '../runtime'
import { verifyNip98 } from './nip98'
import type { BunRoutes } from './types'

export const MAX_UNFUNDED = 15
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
	file?: () => string
	funds?: FundsReader
	now?: () => number
	verify?: Parameters<typeof verifyNip98>[1]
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
export function esploraFunds(base = process.env.TIP_JAR_ESPLORA_URL || 'https://mempool.space/api'): FundsReader {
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
	const file = deps.file ?? (() => process.env.TIP_JAR_FILE || './data/tip-jar/onchain.json')
	const funds = deps.funds ?? esploraFunds()
	const now = deps.now ?? (() => Date.now())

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

	const limited = (request: Request): boolean => {
		const ip = clientIp(request)
		const hourAgo = now() - 3_600_000
		const hits = (rate.get(ip) ?? []).filter((t) => t > hourAgo)
		if (hits.length >= RATE_PER_HOUR) return true
		hits.push(now())
		rate.set(ip, hits)
		return false
	}

	return {
		'/api/tip/status': {
			GET: () => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const w = wallet()
				return json({ onchain: !!w, network: w ? (w.hrp === 'bc' ? 'mainnet' : 'testnet') : null })
			},
		},
		'/api/tip/onchain-address': {
			POST: async (request) => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const w = wallet()
				if (!w) return json({ error: 'onchain-not-set-up' }, 503)
				if (limited(request)) return json({ error: 'slow-down' }, 429)
				let body: { amount?: unknown; message?: unknown; anon?: unknown }
				try {
					body = (await request.clone().json()) as typeof body
				} catch {
					body = {}
				}
				const amount =
					typeof body.amount === 'number' && Number.isInteger(body.amount) && body.amount > 0 && body.amount <= MAX_AMOUNT_SATS
						? body.amount
						: null
				const message = typeof body.message === 'string' ? cleanMessage(body.message) : ''
				const anonymous = body.anon === true
				const auth = anonymous || !request.headers.get('authorization') ? null : verifyNip98(request, deps.verify)
				if (auth && !auth.ok) return json({ error: auth.reason }, 401)
				const tipper = auth?.ok ? auth.pubkey : null

				return serial(async () => {
					const path = file()
					const store = readStore(path)
					const stamp = Math.floor(now() / 1000)
					const unfunded: StoredAddress[] = []
					for (const row of store.addresses) {
						const f = cache.get(row.address)?.value
						if (!f || (f.sats === 0 && f.pendingSats === 0)) unfunded.push(row)
					}
					let row: StoredAddress | null = null
					if (unfunded.length >= MAX_UNFUNDED) {
						// Re-issue the oldest unpaid address, but only after a fresh look says it is still empty.
						for (const candidate of [...unfunded].sort((a, b) => a.requestedAt - b.requestedAt)) {
							const f = await fundsOf(candidate.address, true)
							if (f && f.sats === 0 && f.pendingSats === 0) {
								row = candidate
								break
							}
						}
						if (!row) return json({ error: 'try-later' }, 503)
						Object.assign(row, { tipper, message, amount, requestedAt: stamp })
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
			GET: async () => {
				if (!isAdded()) return json({ error: 'plugin-not-added' }, 404)
				const store = readStore(file())
				const rows: OnchainTipRow[] = []
				for (const row of store.addresses) {
					const f = await fundsOf(row.address)
					if (!f || (f.sats === 0 && f.pendingSats === 0)) continue
					rows.push({
						address: row.address,
						sats: f.sats,
						pendingSats: f.pendingSats,
						tipper: row.tipper,
						message: row.message,
						requestedAt: row.requestedAt,
						confirmedAt: f.confirmedAt,
					})
				}
				return json({ rows })
			},
		},
	}
}
