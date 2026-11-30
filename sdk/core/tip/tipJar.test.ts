import { describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import {
	shortNpub,
	allocate,
	awaitingApproval,
	heldMessages,
	bolt11AmountMsat,
	buildHideTemplate,
	buildSpendTemplate,
	buildStream,
	buildTipZapRequest,
	cleanMessage,
	CODE_COMMENT_THRESHOLD_SATS,
	CREDIT_THRESHOLD_SATS,
	creditThreshold,
	fixesFor,
	fuelledByMarkdown,
	lifetimeTotals,
	newSpendId,
	onchainTips,
	parseTipReceipt,
	rankSupporters,
	readLedger,
	spendCredits,
	supporters,
	tipperReceipt,
	tipStats,
	trustedLedgerKeys,
	type SignedEventLike,
	type TipRecord,
	type TipSpend,
} from './tipJar'
import { parseTipWalletKey, tipAddressAt } from './onchainAddress'

const tipKey = generateSecretKey()
const tipPubkey = getPublicKey(tipKey)
const providerKey = generateSecretKey()
const providerPubkey = getPublicKey(providerKey)
const ownerKey = generateSecretKey()
const ownerPubkey = getPublicKey(ownerKey)
const alice = generateSecretKey()
const alicePk = getPublicKey(alice)
const bob = generateSecretKey()
const bobPk = getPublicKey(bob)

const verify = (event: SignedEventLike) => verifyEvent(event as Parameters<typeof verifyEvent>[0])

/** A 21-sat-multiple invoice prefix is all the parser reads; the rest is opaque. */
const invoiceFor = (sats: number) => `lnbc${sats * 10}n1pjexampleinvoicedata`

function receipt(sender: Uint8Array, sats: number, opts: { message?: string; anonymous?: boolean; at?: number; signer?: Uint8Array } = {}) {
	const request = finalizeEvent(
		buildTipZapRequest({
			tipPubkey,
			amountSats: sats,
			relays: ['wss://relay.example'],
			lnurl: 'lnurl1example',
			message: opts.message,
			anonymous: !!opts.anonymous,
			createdAt: opts.at ?? 1_700_000_000,
		}),
		sender,
	)
	return finalizeEvent(
		{
			kind: 9735,
			created_at: opts.at ?? 1_700_000_000,
			tags: [
				['p', tipPubkey],
				['P', getPublicKey(sender)],
				['bolt11', invoiceFor(sats)],
				['description', JSON.stringify(request)],
			],
			content: '',
		},
		opts.signer ?? providerKey,
	) as SignedEventLike
}

const check = { tipPubkey, providerPubkey, verify }

describe('zap receipts', () => {
	test('reads amount, tipper and message from a good receipt', () => {
		const tip = parseTipReceipt(receipt(alice, 10_000, { message: 'stack sats, ship code' }), check)
		expect(tip).toMatchObject({ rail: 'lightning', sats: 10_000, tipper: alicePk, message: 'stack sats, ship code' })
	})

	test('an anon tag credits nobody', () => {
		expect(parseTipReceipt(receipt(alice, 1_000, { anonymous: true }), check)?.tipper).toBeNull()
	})

	test('refuses a receipt signed by someone other than the provider', () => {
		expect(parseTipReceipt(receipt(alice, 1_000, { signer: bob }), check)).toBeNull()
	})

	test('refuses a zap request whose amount differs from the invoice', () => {
		const event = receipt(alice, 1_000)
		const tags = event.tags.map((t) => (t[0] === 'bolt11' ? ['bolt11', invoiceFor(5_000)] : t))
		const forged = finalizeEvent({ kind: 9735, created_at: event.created_at, tags, content: '' }, providerKey) as SignedEventLike
		expect(parseTipReceipt(forged, check)).toBeNull()
	})

	test('refuses a tampered zap request', () => {
		const event = receipt(alice, 1_000)
		const request = JSON.parse(event.tags.find((t) => t[0] === 'description')![1])
		request.content = 'changed'
		const tags = event.tags.map((t) => (t[0] === 'description' ? ['description', JSON.stringify(request)] : t))
		const forged = finalizeEvent({ kind: 9735, created_at: event.created_at, tags, content: '' }, providerKey) as SignedEventLike
		expect(parseTipReceipt(forged, check)).toBeNull()
	})

	test('refuses a receipt with a bad signature, or when the provider is unknown', () => {
		const event = receipt(alice, 1_000)
		expect(parseTipReceipt({ ...JSON.parse(JSON.stringify(event)), content: 'edited' }, check)).toBeNull()
		expect(parseTipReceipt(event, { ...check, providerPubkey: null })).toBeNull()
	})

	test('bolt11 amounts', () => {
		expect(bolt11AmountMsat('lnbc100n1abc')).toBe(10_000)
		expect(bolt11AmountMsat('lnbc25u1abc')).toBe(2_500_000)
		expect(bolt11AmountMsat('lnbc1m1abc')).toBe(100_000_000)
		expect(bolt11AmountMsat('lnbc1abc')).toBeNull()
	})

	test('messages are one plain line, capped', () => {
		expect(cleanMessage('  gm\n\n<b>hi</b>  ')).toBe('gm <b>hi</b>')
		expect(cleanMessage('x'.repeat(500)).length).toBe(140)
	})
})

const tip = (id: string, tipper: string | null, sats: number, at: number): TipRecord => ({
	id,
	rail: 'lightning',
	sats,
	tipper,
	message: '',
	at,
})
const spend = (id: string, sats: number, spentAt: number, status: 'working' | 'shipped' = 'shipped'): TipSpend => ({
	id,
	author: ownerPubkey,
	title: id,
	sats,
	pr: `https://github.com/PlebeianApp/Reckless/pull/${id.length}`,
	status,
	spentAt,
	shippedAt: status === 'shipped' ? spentAt + 10 : null,
	note: '',
	createdAt: spentAt,
})

describe('oldest-first allocation', () => {
	const tips = [tip('t2', bobPk, 5_000, 200), tip('t1', alicePk, 10_000, 100), tip('t3', null, 2_000, 300)]

	test('spends the oldest tips first and splits across tippers', () => {
		const result = allocate(tips, [spend('timer', 4_000, 150), spend('signer', 8_000, 250)])
		expect(result.spends[0].contributions).toEqual([{ tipper: alicePk, tipId: 't1', sats: 4_000 }])
		expect(result.spends[1].contributions).toEqual([
			{ tipper: alicePk, tipId: 't1', sats: 6_000 },
			{ tipper: bobPk, tipId: 't2', sats: 2_000 },
		])
		expect(result.balance).toBe(17_000 - 12_000)
	})

	test('a spend bigger than the jar records what was unfunded', () => {
		const result = allocate(tips, [spend('big', 20_000, 400)])
		expect(result.spends[0].unfunded).toBe(3_000)
		expect(result.spent).toBe(17_000)
		expect(result.balance).toBe(0)
	})

	test('supporters, ranking, receipts and stats', () => {
		const allocation = allocate(tips, [spend('timer', 4_000, 150), spend('signer', 8_000, 250)])
		const list = supporters(tips, allocation)
		expect(list.find((s) => s.pubkey === alicePk)).toMatchObject({ total: 10_000, spent: 10_000, shipped: 2 })
		expect(rankSupporters(tips, list, 'biggest').map((s) => s.pubkey)).toEqual([alicePk, bobPk])
		expect(rankSupporters(tips, list, 'recent').map((s) => s.pubkey)).toEqual([bobPk, alicePk])
		const receiptView = tipperReceipt(bobPk, tips, allocation)
		expect(receiptView).toMatchObject({ total: 5_000, spent: 2_000, waiting: 3_000 })
		const stats = tipStats(tips, allocation)
		expect(stats).toMatchObject({ tipped: 17_000, spent: 12_000, shipped: 2, named: 2, averageFix: 6_000 })
		expect(fixesFor(12_000, stats.averageFix)).toBe(2)
	})

	test('the month view counts only this month', () => {
		const at = Date.UTC(2026, 10, 15) / 1000
		const monthTips = [tip('a', alicePk, 1_000, Date.UTC(2026, 9, 30) / 1000), tip('b', bobPk, 500, Date.UTC(2026, 10, 2) / 1000)]
		const list = supporters(monthTips, allocate(monthTips, []))
		expect(rankSupporters(monthTips, list, 'month', at).map((s) => s.pubkey)).toEqual([bobPk])
	})

	test('the stream is newest first and blanks hidden messages', () => {
		const withMessage = [{ ...tip('t9', alicePk, 1_000, 500), message: 'rude' }]
		const stream = buildStream(withMessage, allocate(withMessage, [spend('x', 500, 400)]), new Set(['t9']))
		expect(stream.map((item) => item.type)).toEqual(['tip', 'shipped', 'spent'])
		expect(stream[0].type === 'tip' && stream[0].message).toBe('')
	})
})

describe('ledger records', () => {
	const trusted = trustedLedgerKeys(tipPubkey, ownerPubkey)

	test.each(['http://example.test/review', 'file:///fixture', '/relative'])('does not expose a non-HTTPS spend link (%s)', (url) => {
		const template = buildSpendTemplate(tipPubkey, { id: 'safe-link', title: 'Link review', sats: 100, status: 'working' }, 100)
		const event = finalizeEvent({ ...template, tags: [...template.tags, ['r', url]] }, ownerKey)
		expect(readLedger([event], trusted).spends[0]?.pr).toBeNull()
	})

	test('a spend round-trips and the newest version wins', () => {
		const first = finalizeEvent(
			buildSpendTemplate(tipPubkey, { id: 'timer-fix', title: 'Auction timer', sats: 4_120, status: 'working' }, 100),
			ownerKey,
		) as SignedEventLike
		const second = finalizeEvent(
			buildSpendTemplate(
				tipPubkey,
				{ id: 'timer-fix', title: 'Auction timer', sats: 4_120, status: 'shipped', pr: 'https://github.com/x/y/pull/1', spentAt: 100 },
				200,
			),
			ownerKey,
		) as SignedEventLike
		const ledger = readLedger([first, second], trusted)
		expect(ledger.spends).toHaveLength(1)
		expect(ledger.spends[0]).toMatchObject({ status: 'shipped', spentAt: 100, shippedAt: 200, pr: 'https://github.com/x/y/pull/1' })
	})

	test('records from an untrusted key are ignored', () => {
		const event = finalizeEvent(
			buildSpendTemplate(tipPubkey, { id: 'evil', title: 'Nope', sats: 1, status: 'working' }),
			alice,
		) as SignedEventLike
		expect(readLedger([event], trusted).spends).toEqual([])
	})

	test('hide and show toggle', () => {
		const hide = finalizeEvent(buildHideTemplate('abc', true, 100), tipKey) as SignedEventLike
		const show = finalizeEvent(buildHideTemplate('abc', false, 200), tipKey) as SignedEventLike
		expect(readLedger([hide], trusted).hidden.has('abc')).toBe(true)
		expect(readLedger([hide, show], trusted).hidden.has('abc')).toBe(false)
	})

	test('messages are held until approved', () => {
		const tips = [{ ...tip('m1', alicePk, 100, 1), message: 'gm' }, { ...tip('m2', bobPk, 100, 2), message: 'hi' }, tip('m3', bobPk, 1, 3)]
		const approve = finalizeEvent(buildHideTemplate('m1', false, 100), tipKey) as SignedEventLike
		const ledger = readLedger([approve], trusted)
		expect([...heldMessages(tips, ledger)]).toEqual(['m2'])
		expect(awaitingApproval(tips, ledger).map((t) => t.id)).toEqual(['m2'])
	})

	test('spend templates refuse bad input', () => {
		expect(() => buildSpendTemplate(tipPubkey, { id: 'ok', title: '', sats: 1, status: 'working' })).toThrow()
		expect(() => buildSpendTemplate(tipPubkey, { id: 'ok', title: 'x', sats: 0, status: 'working' })).toThrow()
		expect(() => buildSpendTemplate(tipPubkey, { id: 'ok', title: 'x', sats: 1, status: 'working', pr: 'javascript:alert(1)' })).toThrow()
		expect(newSpendId('Auction timer drift!', 1_700_000_000)).toMatch(/^auction-timer-drift-[a-z0-9]+$/)
	})
})

describe('credits', () => {
	test('trailers name every backer; the comment only big tippers', () => {
		const tips = [tip('t1', alicePk, CODE_COMMENT_THRESHOLD_SATS, 100), tip('t2', bobPk, 500, 110), tip('t3', null, 500, 120)]
		const allocation = allocate(tips, [spend('feature', 11_000, 200)])
		const credits = spendCredits(
			allocation.spends[0],
			lifetimeTotals(tips),
			(pk) => (pk === alicePk ? '@alice' : '@bob'),
			'https://shop.example/',
		)
		expect(credits.trailers).toEqual([
			expect.stringMatching(/^Fuelled-by: @alice <npub1/),
			expect.stringMatching(/^Fuelled-by: @bob <npub1/),
		])
		expect(credits.comment).toBe(`⚡ Fuelled by @alice (${shortNpub(alicePk)}) — 11,000 sats · https://shop.example/tip/r/feature`)
		// FUELLED_BY.md names only backers at the credit bar; the rest are counted.
		const md = fuelledByMarkdown(allocation, (pk) => (pk === alicePk ? '@alice' : '@bob'), undefined, lifetimeTotals(tips))
		expect(md).toContain('| @alice, +2 more |')
		expect(fuelledByMarkdown(allocation, () => '@x')).toContain('| 3 tippers |')
		// A lower bar, set by the owner, names @bob too.
		const lowered = spendCredits(allocation.spends[0], lifetimeTotals(tips), (pk) => (pk === alicePk ? '@alice' : '@bob'), undefined, 500)
		expect(lowered.comment).toContain('@bob')
		expect(creditThreshold(500)).toBe(500)
		expect(creditThreshold(5)).toBe(CREDIT_THRESHOLD_SATS)
		expect(creditThreshold(undefined)).toBe(CREDIT_THRESHOLD_SATS)
	})
})

describe('onchain', () => {
	test('BIP84 test vector: first receive address', () => {
		// BIP84's published vector for "abandon abandon … about", account 0.
		const wallet = parseTipWalletKey(
			'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs',
		)
		expect(tipAddressAt(wallet, 0)).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
		expect(tipAddressAt(wallet, 1)).toBe('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g')
	})

	test('refuses private keys and junk', () => {
		expect(() =>
			parseTipWalletKey('zprvAWgYBBk7JR8Gjrh4UJQ2uJdG1r3WNRRfURiABBE3RvMXYSrRJL62XuezvGdPvG6GFBZduosCc1YP5wixPox7zhZLfiUm8aunE96BBa4Kei5'),
		).toThrow(/private/)
		expect(() => parseTipWalletKey('hello')).toThrow()
	})

	test('only confirmed onchain money counts as a tip', () => {
		const rows = [
			{ address: 'bc1qa', sats: 5_000, pendingSats: 0, tipper: alicePk, message: 'hi', requestedAt: 1, confirmedAt: 10 },
			{ address: 'bc1qb', sats: 0, pendingSats: 2_000, tipper: null, message: '', requestedAt: 1, confirmedAt: null },
		]
		expect(onchainTips(rows)).toEqual([{ id: 'onchain:bc1qa', rail: 'onchain', sats: 5_000, tipper: alicePk, message: 'hi', at: 10 }])
	})
})
