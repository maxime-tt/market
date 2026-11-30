/**
 * ui/tip/tip-views.test.tsx — the Tip Jar views (ADR-0062): the public page,
 * a tipper's receipt and a spend, drawn from props only.
 */

import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { allocate, buildStream, rankSupporters, supporters, tipStats, type TipRecord, type TipSpend } from '@sdk/core/tip/tipJar'
import { SpendView, TipPageView, type TipBoxProps, type TipPageViewProps } from './tip-views'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const tips: TipRecord[] = [
	{ id: '1'.repeat(64), rail: 'lightning', sats: 10_000, tipper: A, message: 'keep going', at: 1_000 },
	{ id: '2'.repeat(64), rail: 'onchain', sats: 5_000, tipper: null, message: '', at: 2_000 },
	{ id: '3'.repeat(64), rail: 'lightning', sats: 2_100, tipper: B, message: 'secret note', at: 3_000 },
]
const spends: TipSpend[] = [
	{
		id: 'faster-search-abc123',
		author: A,
		title: 'Faster search',
		sats: 12_000,
		pr: 'https://github.com/PlebeianApp/Reckless/pull/99',
		status: 'shipped',
		spentAt: 2_500,
		shippedAt: 2_600,
		note: '',
		createdAt: 2_500,
	},
]
const allocation = allocate(tips, spends)
// B's message is held: not approved yet.
const hidden = new Set([tips[2].id])
const list = supporters(tips, allocation, hidden)
const personOf = (pk: string) => ({ pubkey: pk, handle: pk === A ? '@alpha' : '@bravo' })

const box: TipBoxProps = {
	rail: 'lightning',
	onRail: () => {},
	lightningAvailable: true,
	onchainAvailable: true,
	preset: 10_000,
	onPreset: () => {},
	custom: '',
	onCustom: () => {},
	amount: 10_000,
	message: '',
	onMessage: () => {},
	credit: true,
	onCredit: () => {},
	me: null,
	buys: null,
	busy: false,
	error: null,
	onTip: () => {},
	payment: null,
	onchain: null,
	onReset: () => {},
	thanks: null,
}

const page = (over: Partial<TipPageViewProps> = {}) =>
	renderToStaticMarkup(
		createElement(TipPageView, {
			status: 'ready',
			siteName: 'Reckless',
			stats: tipStats(tips, allocation),
			balance: allocation.balance,
			box,
			supporters: rankSupporters(tips, list, 'biggest', 4_000),
			sort: 'biggest',
			onSort: () => {},
			stream: buildStream(tips, allocation, hidden),
			streamFilter: 'all',
			onStreamFilter: () => {},
			pendingOnchain: 0,
			personOf,
			now: 4_000,
			receiptHref: (pk) => `/tip/${pk}`,
			spendHref: (id) => `/tip/r/${id}`,
			example: { person: null, total: 10_000, spent: 7_000, waiting: 3_000, parts: [], sample: true },
			code: { file: 'x.ts', comment: '⚡ Fuelled by @alpha — 10,000 sats', trailer: 'Fuelled-by: @alpha <npub1…>' },
			...over,
		}),
	)

describe('TipPageView', () => {
	test('shows supporters by @handle, and the spend', () => {
		const html = page()
		expect(html).toContain('@alpha')
		expect(html).toContain('Faster search')
		expect(html).toContain('/tip/r/faster-search-abc123')
	})

	test('an approved message shows, a held one does not', () => {
		const html = page()
		expect(html).toContain('keep going')
		expect(html).not.toContain('secret note')
	})

	test('says closed when the jar is off', () => {
		const html = page({ status: 'off' })
		expect(html).toContain('Tips are closed.')
		expect(html).not.toContain('@alpha')
	})

	test('no inline scripts', () => {
		expect(page()).not.toContain('<script')
	})
})

describe('SpendView', () => {
	test('names backers and leaves anonymous sats unnamed', () => {
		const spend = allocation.spends[0]
		const html = renderToStaticMarkup(
			createElement(SpendView, {
				status: 'ready',
				spend,
				backers: [
					{ person: personOf(A), sats: 10_000 },
					{ person: null, sats: 2_000 },
				],
				trailers: ['Fuelled-by: @alpha <npub1…>'],
				comment: null,
			}),
		)
		expect(html).toContain('@alpha')
		expect(html).toContain('Fuelled-by: @alpha')
		expect(html).toContain('Faster search')
	})
})
