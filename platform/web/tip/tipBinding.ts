/**
 * platform/web/tip/tipBinding.ts — reads, payments and publishing for the Tip
 * Jar (ADR-0061).
 *
 * The protocol (zap requests, receipt checks, the ledger, oldest-first maths
 * and credits) is in `@sdk/core/tip/tipJar`. This file only moves things:
 *
 * - Lightning: the tip wallet's profile names a Lightning address. We fetch
 *   its LNURL-pay info, sign a zap request (with the tipper's signer, or a
 *   throwaway key for an anonymous tip), and ask the callback for an invoice.
 *   The provider publishes the zap receipt; the page counts only receipts
 *   signed by that provider's key. A paid invoice alone is not a tip.
 * - Onchain: the server hands out a fresh address (`/api/tip/onchain-address`)
 *   and reports what each received (`/api/tip/onchain`).
 * - The ledger: spends and message approvals are kind-30078 events signed by
 *   the tip wallet key or the site owner.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { bech32 } from '@scure/base'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { nip19 } from 'nostr-tools'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { setPluginAdded, isPluginAdded } from '@sdk/config/plugins'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { verifyNostrEventSignature } from '@sdk/core/nostr/eventSignature'
import {
	creditThreshold,
	CREDIT_THRESHOLD_MIN_SATS,
	bolt11AmountMsat,
	buildHideTemplate,
	buildSpendTemplate,
	buildTipZapRequest,
	dedupeTips,
	isHexPubkey,
	onchainTips,
	parseTipReceipt,
	readLedger,
	TIP_JAR_PLUGIN_ID,
	tipLedgerFilter,
	tipReceiptsFilter,
	trustedLedgerKeys,
	type EventTemplate,
	type OnchainTipRow,
	type SignedEventLike,
	type SpendInput,
	type TipLedger,
	type TipRecord,
} from '@sdk/core/tip/tipJar'
import { getReadContext } from '@platform/web/readContext'
import { getAppNdk, publishAppNostrEvent, signNostrEvent } from '@platform/web/ndkPublishContext'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { useProfile } from '@platform/web/profiles/profileQuery'
import type { Event } from 'nostr-tools'

export const tipKeys = {
	all: ['tip-jar'] as const,
	lnurl: (address: string) => ['tip-jar', 'lnurl', address] as const,
	book: (tipPubkey: string, provider: string) => ['tip-jar', 'book', tipPubkey, provider] as const,
	status: ['tip-jar', 'status'] as const,
}

const POLL_MS = 15_000

// ---------------------------------------------------------------------------
// Site settings
// ---------------------------------------------------------------------------

export interface TipJarConfig {
	loading: boolean
	pluginAdded: boolean
	tipPubkey: string | null
	ownerPk: string | null
	siteUrl: string
	siteName: string
	/** Lifetime sats for FUELLED_BY.md and code-comment credit. */
	creditThreshold: number
	/** Where the zap receipt should be published: our relay first, then public ones. */
	relays: string[]
}

export function useTipJarConfig(): TipJarConfig {
	const { data: config, isLoading } = useConfigQuery()
	const settings = config?.appSettings ?? null
	const tipPubkey = settings?.tipJar?.pubkey ?? null
	const relays = [config?.appRelay, ...(config?.publicRelays ?? [])].filter((r): r is string => !!r && /^wss?:\/\//.test(r))
	return {
		loading: isLoading,
		pluginAdded: isPluginAdded(settings, TIP_JAR_PLUGIN_ID),
		tipPubkey: isHexPubkey(tipPubkey) ? tipPubkey : null,
		ownerPk: settings?.ownerPk && isHexPubkey(settings.ownerPk) ? settings.ownerPk : null,
		siteUrl: config?.siteUrl || (typeof window !== 'undefined' ? window.location.origin : ''),
		siteName: settings?.displayName || config?.displayName || 'Plebeian',
		creditThreshold: creditThreshold(settings?.tipJar?.creditThresholdSats),
		relays: [...new Set(relays)].slice(0, 5),
	}
}

/** Save the tip wallet's pubkey into the site settings (owner or admin; the server checks the signature again). */
export function useSaveTipWallet() {
	const save = useSaveTipJarSettings()
	return async (pubkey: string) => {
		if (!isHexPubkey(pubkey)) throw new Error('That is not a valid npub')
		await save({ pubkey })
	}
}

/** Save the credit bar (lifetime sats for FUELLED_BY.md and code comments). */
export function useSaveCreditThreshold() {
	const save = useSaveTipJarSettings()
	return async (sats: number) => {
		if (!Number.isInteger(sats) || sats < CREDIT_THRESHOLD_MIN_SATS)
			throw new Error(`The credit bar must be at least ${CREDIT_THRESHOLD_MIN_SATS} sats`)
		await save({ creditThresholdSats: sats })
	}
}

function useSaveTipJarSettings() {
	const { data: config } = useConfigQuery()
	const queryClient = useQueryClient()
	return async (patch: { pubkey?: string; creditThresholdSats?: number }) => {
		if (!config?.appSettings || !config.appRelay) throw new Error('Site settings are still loading')
		const pubkey = patch.pubkey ?? config.appSettings.tipJar?.pubkey
		if (!isHexPubkey(pubkey)) throw new Error('Save the tip wallet first')
		const settings = {
			...config.appSettings,
			handlerId: config.handlerId,
			// Merge, so saving one field never drops the other.
			tipJar: { ...config.appSettings.tipJar, ...patch, pubkey },
			// Saving a tip wallet also adds the plugin, so the page goes live in one step.
			plugins: setPluginAdded(config.appSettings.plugins, TIP_JAR_PLUGIN_ID, true, { version: '0.1.0' }),
		}
		const event = createHandlerInfoEventData(
			config.appSettings.ownerPk,
			settings,
			config.appRelay,
			config.handlerId,
			config.appSettings.siteUrl,
		)
		await submitAppSettings(await signNostrEvent(event))
		await new Promise((resolve) => setTimeout(resolve, 800))
		await queryClient.invalidateQueries({ queryKey: configKeys.all })
	}
}

/** `npub1…` or hex to hex; null for anything else. */
export function pubkeyFromInput(value: string): string | null {
	const v = value.trim()
	if (isHexPubkey(v)) return v
	try {
		const decoded = nip19.decode(v) as { type: string; data: unknown }
		if (decoded.type === 'npub' && isHexPubkey(decoded.data)) return decoded.data
		const pointer = decoded.data as { pubkey?: unknown } | null
		if (decoded.type === 'nprofile' && isHexPubkey(pointer?.pubkey)) return pointer.pubkey
	} catch {
		// not bech32
	}
	return null
}

// ---------------------------------------------------------------------------
// Lightning address
// ---------------------------------------------------------------------------

export interface LnurlPayInfo {
	callback: string
	minSendable: number
	maxSendable: number
	allowsNostr: boolean
	nostrPubkey: string | null
	/** The bech32 `lnurl` the zap request names. */
	lnurl: string
}

/** `name@domain` to its LNURL-pay URL; null for anything else. */
export function lnurlpUrl(address: string): string | null {
	const match = /^([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(address.trim())
	if (!match) return null
	return `https://${match[2].toLowerCase()}/.well-known/lnurlp/${encodeURIComponent(match[1].toLowerCase())}`
}

export function encodeLnurl(url: string): string {
	return bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), 2000)
}

export async function fetchLnurlPay(address: string, fetchImpl: typeof fetch = fetch): Promise<LnurlPayInfo> {
	const url = lnurlpUrl(address)
	if (!url) throw new Error('Not a Lightning address')
	const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) })
	if (!response.ok) throw new Error(`Lightning address answered ${response.status}`)
	const body = (await response.json()) as Record<string, unknown>
	if (body.status === 'ERROR' || typeof body.callback !== 'string') throw new Error('Lightning address is not set up for payments')
	const callback = String(body.callback)
	if (!/^https:\/\//.test(callback)) throw new Error('Lightning address callback is not https')
	return {
		callback,
		minSendable: Number(body.minSendable) || 1000,
		maxSendable: Number(body.maxSendable) || 0,
		allowsNostr: body.allowsNostr === true,
		nostrPubkey: typeof body.nostrPubkey === 'string' && isHexPubkey(body.nostrPubkey) ? body.nostrPubkey : null,
		lnurl: encodeLnurl(url),
	}
}

export interface TipWallet {
	loading: boolean
	lud16: string | null
	info: LnurlPayInfo | null
	error: string | null
	/** Ready for zaps: a Lightning address whose provider signs receipts. */
	zaps: boolean
}

export function useTipWallet(tipPubkey: string | null): TipWallet {
	const profile = useProfile(tipPubkey ?? undefined)
	const raw = profile.data?.profile as { lud16?: string; lud06?: string } | null | undefined
	const lud16 = raw?.lud16?.trim() || null
	const lnurl = useQuery({
		queryKey: tipKeys.lnurl(lud16 ?? ''),
		queryFn: () => fetchLnurlPay(lud16!),
		enabled: !!lud16,
		staleTime: 10 * 60_000,
		retry: 1,
	})
	const info = lnurl.data ?? null
	return {
		loading: profile.isLoading || (!!lud16 && lnurl.isLoading),
		lud16,
		info,
		error: lnurl.error ? (lnurl.error as Error).message : null,
		zaps: !!info?.allowsNostr && !!info.nostrPubkey,
	}
}

export interface TipInvoiceInput {
	info: LnurlPayInfo
	tipPubkey: string
	amountSats: number
	message: string
	/** Credit nobody: signed with a throwaway key, tagged `anon`. */
	anonymous: boolean
	relays: string[]
}

/** Sign the zap request and get an invoice for exactly `amountSats`. */
export async function requestTipInvoice(input: TipInvoiceInput, fetchImpl: typeof fetch = fetch): Promise<string> {
	const msat = input.amountSats * 1000
	if (msat < input.info.minSendable)
		throw new Error(`The smallest tip this wallet takes is ${Math.ceil(input.info.minSendable / 1000)} sats`)
	if (input.info.maxSendable && msat > input.info.maxSendable)
		throw new Error(`The biggest tip this wallet takes is ${Math.floor(input.info.maxSendable / 1000).toLocaleString('en-GB')} sats`)
	const template = buildTipZapRequest({
		tipPubkey: input.tipPubkey,
		amountSats: input.amountSats,
		relays: input.relays,
		lnurl: input.info.lnurl,
		message: input.message,
		anonymous: input.anonymous,
	})
	const signer = input.anonymous ? null : getActiveSignerCapability()
	const signed = signer
		? ((await signer.signEvent(template as Parameters<typeof signer.signEvent>[0])) as SignedEventLike)
		: (finalizeEvent(template, generateSecretKey()) as SignedEventLike)
	const url = new URL(input.info.callback)
	url.searchParams.set('amount', String(msat))
	url.searchParams.set('nostr', JSON.stringify(signed))
	url.searchParams.set('lnurl', input.info.lnurl)
	const response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(15_000) })
	const body = (await response.json().catch(() => ({}))) as { pr?: string; reason?: string; status?: string }
	if (!response.ok || body.status === 'ERROR' || typeof body.pr !== 'string')
		throw new Error(body.reason || 'The wallet did not give an invoice')
	// The invoice must be for the amount asked; anything else is refused before it reaches a wallet.
	if (bolt11AmountMsat(body.pr) !== msat) throw new Error('The invoice amount does not match your tip')
	return body.pr
}

// ---------------------------------------------------------------------------
// Onchain
// ---------------------------------------------------------------------------

export interface TipServerStatus {
	onchain: boolean
	network: string | null
	/** Host that sees every tip address (the Esplora the server asks). */
	lookups?: string | null
}

export function useTipServerStatus(enabled: boolean) {
	return useQuery({
		queryKey: tipKeys.status,
		queryFn: async (): Promise<TipServerStatus> => {
			const response = await fetch('/api/tip/status')
			if (!response.ok) return { onchain: false, network: null }
			return (await response.json()) as TipServerStatus
		},
		enabled,
		staleTime: 60_000,
	})
}

/** NIP-98 header; with a body, its SHA-256 goes in `payload` so the server can bind it. */
async function nip98(url: string, method: string, body?: string): Promise<string> {
	const tags = [
		['u', url],
		['method', method],
	]
	if (body !== undefined) tags.push(['payload', bytesToHex(sha256(new TextEncoder().encode(body)))])
	const event = await signNostrEvent({
		kind: 27235,
		created_at: Math.floor(Date.now() / 1000),
		tags,
		content: '',
	})
	return `Nostr ${btoa(JSON.stringify(event))}`
}

export async function requestOnchainAddress(input: {
	amountSats: number | null
	message: string
	anonymous: boolean
	signedIn: boolean
}): Promise<{ address: string; uri: string; amount: number | null }> {
	const url = new URL('/api/tip/onchain-address', window.location.origin).toString()
	const headers: Record<string, string> = { 'content-type': 'application/json' }
	const payload = JSON.stringify({ amount: input.amountSats ?? undefined, message: input.message, anon: input.anonymous })
	// Signing names the tipper; an anonymous tip sends no signature at all.
	if (!input.anonymous && input.signedIn) headers.authorization = await nip98(url, 'POST', payload)
	const response = await fetch(url, { method: 'POST', headers, body: payload })
	const body = (await response.json().catch(() => ({}))) as { address?: string; uri?: string; amount?: number | null; error?: string }
	if (!response.ok || !body.address || !body.uri) {
		const reason =
			body.error === 'slow-down'
				? 'Too many addresses asked for. Try again in a while.'
				: body.error === 'onchain-not-set-up'
					? 'Onchain tips are not set up here yet.'
					: 'Could not get an address. Try again.'
		throw new Error(reason)
	}
	return { address: body.address, uri: body.uri, amount: body.amount ?? null }
}

/**
 * Paid onchain rows. Public readers get a message only once the owner has
 * approved it; `review` signs the request (owner or tip key) to see held ones.
 */
async function fetchOnchainRows(review = false): Promise<OnchainTipRow[]> {
	const url = new URL('/api/tip/onchain', window.location.origin).toString()
	const headers: Record<string, string> = {}
	if (review && getActiveSignerCapability()) headers.authorization = await nip98(url, 'GET').catch(() => '')
	if (!headers.authorization) delete headers.authorization
	const response = await fetch(url, { headers })
	if (!response.ok) return []
	const body = (await response.json()) as { rows?: OnchainTipRow[] }
	return Array.isArray(body.rows) ? body.rows : []
}

// ---------------------------------------------------------------------------
// The book: tips and ledger
// ---------------------------------------------------------------------------

export interface TipBook {
	tips: TipRecord[]
	ledger: TipLedger
	pendingOnchain: number
}

const verify = (event: SignedEventLike) => verifyNostrEventSignature(event as unknown as Event)

/** Owner or tip key: show or hide one onchain tip's message on the server too. */
export async function approveOnchainMessage(address: string, approve: boolean): Promise<void> {
	const url = new URL('/api/tip/onchain-approve', window.location.origin).toString()
	const payload = JSON.stringify({ address, approve })
	const response = await fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: await nip98(url, 'POST', payload) },
		body: payload,
	})
	if (!response.ok) throw new Error('The server did not accept the approval')
}

export async function fetchTipBook(
	tipPubkey: string,
	providerPubkey: string | null,
	ownerPk: string | null,
	review = false,
): Promise<TipBook> {
	const trusted = trustedLedgerKeys(tipPubkey, ownerPk)
	const read = getReadContext()
	// fetch: bounded reads for one public page, refreshed on a timer; not a live subscription.
	const [receipts, ledgerEvents, onchain] = await Promise.all([
		providerPubkey ? read.fetch([tipReceiptsFilter(tipPubkey, providerPubkey)]) : Promise.resolve([]),
		trusted.length ? read.fetch([tipLedgerFilter(trusted)]) : Promise.resolve([]),
		fetchOnchainRows(review).catch(() => [] as OnchainTipRow[]),
	])
	const lightning = (receipts as SignedEventLike[])
		.map((event) => parseTipReceipt(event, { tipPubkey, providerPubkey, verify }))
		.filter((tip): tip is TipRecord => !!tip)
	const ledger = readLedger(
		(ledgerEvents as SignedEventLike[]).filter((event) => verify(event)),
		trusted,
	)
	return {
		tips: dedupeTips([...lightning, ...onchainTips(onchain)]),
		ledger,
		pendingOnchain: onchain.reduce((sum, row) => sum + (row.pendingSats || 0), 0),
	}
}

/** `review` (admin page): signs the onchain read once, and does not poll, so the signer is not asked every few seconds. */
export function useTipBook(tipPubkey: string | null, providerPubkey: string | null, ownerPk: string | null, review = false) {
	return useQuery({
		queryKey: [...tipKeys.book(tipPubkey ?? '', providerPubkey ?? ''), review ? 'review' : 'public'],
		queryFn: () => fetchTipBook(tipPubkey!, providerPubkey, ownerPk, review),
		enabled: !!tipPubkey,
		refetchInterval: review ? false : POLL_MS,
		staleTime: 5_000,
	})
}

async function signAndPublish(template: EventTemplate): Promise<SignedEventLike> {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('Not connected to relays yet')
	const signer = getActiveSignerCapability()
	if (!signer) throw new Error('Please sign in first')
	const event = await signer.signEvent(template as Parameters<typeof signer.signEvent>[0])
	await publishAppNostrEvent(ndk, event)
	return event as SignedEventLike
}

export function useTipLedgerActions() {
	const queryClient = useQueryClient()
	const refresh = () => queryClient.invalidateQueries({ queryKey: tipKeys.all })
	return {
		publishSpend: async (tipPubkey: string, input: SpendInput) => {
			await signAndPublish(buildSpendTemplate(tipPubkey, input))
			await refresh()
		},
		/** `approve` true shows the message on the page; false hides it. */
		setMessageShown: async (tipId: string, approve: boolean) => {
			// Onchain messages live on the server, so it must know about the approval as well.
			if (tipId.startsWith('onchain:')) await approveOnchainMessage(tipId.slice('onchain:'.length), approve)
			await signAndPublish(buildHideTemplate(tipId, !approve))
			await refresh()
		},
	}
}

/** A person's `@handle` from the invite name registry, or null. */
export async function resolveTipHandle(ref: string): Promise<string | null> {
	const params = new URLSearchParams({ prefix: 'join', ref })
	const response = await fetch(`/api/invite/resolve?${params}`)
	if (!response.ok) return null
	const body = (await response.json()) as { pubkey?: string | null }
	return isHexPubkey(body.pubkey) ? body.pubkey : null
}
