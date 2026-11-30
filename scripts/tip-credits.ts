#!/usr/bin/env bun
/**
 * scripts/tip-credits.ts — print the tip credits for a spend, or rebuild
 * FUELLED_BY.md, from the public Tip Jar record (ADR-0061).
 *
 *   bun scripts/tip-credits.ts --site https://reckless.plebeian.app               # list spends
 *   bun scripts/tip-credits.ts --site https://reckless.plebeian.app --spend <id>  # trailers + comment
 *   bun scripts/tip-credits.ts --site https://reckless.plebeian.app --write       # rewrite FUELLED_BY.md
 *
 * Side effects: network reads only (the site's /api/config and /api/tip/onchain,
 * the tip wallet's Lightning address, and relays). `--write` writes
 * FUELLED_BY.md in the current directory. It never publishes and never signs.
 */
import { SimplePool } from 'nostr-tools/pool'
import * as nip05 from 'nostr-tools/nip05'
import { verifyEvent, type Event } from 'nostr-tools/pure'
import {
	allocate,
	creditThreshold,
	dedupeTips,
	fuelledByMarkdown,
	isHexPubkey,
	lifetimeTotals,
	onchainTips,
	parseTipReceipt,
	readLedger,
	shortNpub,
	spendCredits,
	tipLedgerFilter,
	tipReceiptsFilter,
	trustedLedgerKeys,
	type OnchainTipRow,
	type SignedEventLike,
} from '../sdk/core/tip/tipJar'

const args = process.argv.slice(2)
const flag = (name: string) => {
	const i = args.indexOf(`--${name}`)
	return i >= 0 ? args[i + 1] : undefined
}
const site = (flag('site') ?? 'https://reckless.plebeian.app').replace(/\/+$/, '')
const spendId = flag('spend')
const write = args.includes('--write')

const getJson = async <T>(url: string): Promise<T> => {
	const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
	if (!response.ok) throw new Error(`${url} answered ${response.status}`)
	return (await response.json()) as T
}

const config = await getJson<{
	appRelay?: string
	publicRelays?: string[]
	appSettings?: { ownerPk?: string; tipJar?: { pubkey?: string; creditThresholdSats?: number } }
}>(`${site}/api/config`)
const tipPubkey = config.appSettings?.tipJar?.pubkey
if (!isHexPubkey(tipPubkey)) throw new Error('This site has no tip wallet set')
const threshold = creditThreshold(config.appSettings?.tipJar?.creditThresholdSats)
const ownerPk = isHexPubkey(config.appSettings?.ownerPk) ? config.appSettings!.ownerPk! : null
const relays = [...new Set([config.appRelay, ...(config.publicRelays ?? [])].filter((r): r is string => !!r))].slice(0, 6)

const pool = new SimplePool()
const verify = (event: SignedEventLike) => verifyEvent(event as Event)
try {
	const [profile] = await pool.querySync(relays, { kinds: [0], authors: [tipPubkey], limit: 1 })
	const lud16 = profile ? (JSON.parse(profile.content) as { lud16?: string }).lud16 : undefined
	let provider: string | null = null
	const match = lud16 ? /^([^@]+)@(.+)$/.exec(lud16.trim()) : null
	if (match) {
		const info = await getJson<{ nostrPubkey?: string; allowsNostr?: boolean }>(`https://${match[2]}/.well-known/lnurlp/${match[1]}`)
		if (info.allowsNostr && isHexPubkey(info.nostrPubkey)) provider = info.nostrPubkey
	}
	const trusted = trustedLedgerKeys(tipPubkey, ownerPk)
	const [receipts, ledgerEvents, onchain] = await Promise.all([
		provider ? pool.querySync(relays, tipReceiptsFilter(tipPubkey, provider)) : Promise.resolve([]),
		pool.querySync(relays, tipLedgerFilter(trusted)),
		getJson<{ rows?: OnchainTipRow[] }>(`${site}/api/tip/onchain`)
			.then((b) => b.rows ?? [])
			.catch(() => []),
	])
	const lightning = receipts
		.map((e) => parseTipReceipt(e as SignedEventLike, { tipPubkey, providerPubkey: provider, verify }))
		.filter((t) => !!t)
	const tips = dedupeTips([...lightning, ...onchainTips(onchain)])
	const ledger = readLedger((ledgerEvents as SignedEventLike[]).filter(verify), trusted)
	const allocation = allocate(tips, ledger.spends)

	// Handles: a NIP-05 local part only when the NIP-05 checks out for that key,
	// else the profile name, else a short npub. These end up in code and commits.
	const people = [...new Set(tips.map((t) => t.tipper).filter((p): p is string => !!p))]
	const profiles = people.length ? await pool.querySync(relays, { kinds: [0], authors: people }) : []
	const latest = new Map<string, { nip05?: string; name?: string }>()
	for (const event of profiles.sort((a, b) => a.created_at - b.created_at)) {
		try {
			latest.set(event.pubkey, JSON.parse(event.content) as { nip05?: string; name?: string })
		} catch {
			// unreadable profile: keep the npub
		}
	}
	const handles = new Map<string, string>()
	const safe = (name: string | undefined) => (name && /^[\p{L}\p{N}._-]{1,40}$/u.test(name) ? name : null)
	for (const [pubkey, p] of latest) {
		let name: string | null = null
		const local = p.nip05?.split('@')[0]
		if (p.nip05 && local && local !== '_' && safe(local)) {
			const verified = await nip05.queryProfile(p.nip05).catch(() => null)
			if (verified?.pubkey === pubkey) name = local
		}
		name ??= safe(p.name?.replace(/\s+/g, ''))
		if (name) handles.set(pubkey, `@${name}`)
	}
	const handleOf = (pk: string) => handles.get(pk) ?? shortNpub(pk)

	if (write) {
		await Bun.write('FUELLED_BY.md', fuelledByMarkdown(allocation, handleOf, site, lifetimeTotals(tips), threshold))
		console.log(`FUELLED_BY.md written: ${allocation.spends.filter((s) => s.status === 'shipped').length} shipped spends`)
	} else if (spendId) {
		const spend = allocation.spends.find((s) => s.id === spendId)
		if (!spend) throw new Error(`No spend ${spendId}`)
		const credits = spendCredits(spend, lifetimeTotals(tips), handleOf, site, threshold)
		console.log('# Commit trailers')
		for (const line of credits.trailers) console.log(line)
		console.log('\n# Code comment (backers at the credit bar or above)')
		console.log(credits.comment ? `// ${credits.comment}` : '(none: no backer has reached the credit bar yet)')
	} else {
		console.log(`tipped ${allocation.tipped} · spent ${allocation.spent} · balance ${allocation.balance} sats`)
		for (const s of allocation.spends) console.log(`${s.id}\t${s.status}\t${s.sats}\t${s.title}`)
	}
} finally {
	pool.close(relays)
}
