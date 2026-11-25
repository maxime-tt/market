import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { WalletTransactionHistoryView, type WalletTransactionRow } from './transaction-history-view'

/**
 * The props-only history list (ADR-0049 §8: one view at two depths). What is pinned: the loading
 * and empty states, the row's label/sign/state, the glance cap, and the `seeAll` slot — the facts
 * both depths (the account-menu glance and the /wallet screen) rely on.
 */

const row = (overrides: Partial<WalletTransactionRow> = {}): WalletTransactionRow => ({
	id: 'op:send:1',
	type: 'send',
	direction: 'out',
	amount: 100,
	unit: 'sat',
	mintUrl: 'https://mint.example.com',
	state: 'finalized',
	createdAt: 1_700_000_000_000,
	...overrides,
})

describe('WalletTransactionHistoryView', () => {
	test('loading holds the list back', () => {
		const markup = renderToStaticMarkup(<WalletTransactionHistoryView rows={[]} isLoading />)
		expect(markup).toContain('Loading transactions…')
		expect(markup).not.toContain('wallet-history-row')
	})

	test('a settled empty read shows the empty text, not a bare nothing', () => {
		const markup = renderToStaticMarkup(<WalletTransactionHistoryView rows={[]} isLoading={false} emptyText="Nothing on this device." />)
		expect(markup).toContain('Nothing on this device.')
		expect(markup).toContain('data-testid="wallet-history-empty"')
	})

	test('a row carries its label, signed amount and verbatim state', () => {
		const markup = renderToStaticMarkup(
			<WalletTransactionHistoryView rows={[row({ type: 'mint', direction: 'in', amount: 1000, state: 'pending' })]} isLoading={false} />,
		)
		expect(markup).toContain('Deposit')
		expect(markup).toContain('+1,000 sat')
		expect(markup).toContain('pending')
		expect(markup).toContain('mint.example.com')
	})

	test('money out is signed as minus', () => {
		const markup = renderToStaticMarkup(<WalletTransactionHistoryView rows={[row({ type: 'melt', direction: 'out' })]} isLoading={false} />)
		expect(markup).toContain('Lightning payment')
		expect(markup).toContain('−100 sat')
	})

	test('maxRows caps the glance depth', () => {
		const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })]
		const markup = renderToStaticMarkup(<WalletTransactionHistoryView rows={rows} isLoading={false} maxRows={2} />)
		expect(markup.match(/data-testid="wallet-history-row"/g)?.length).toBe(2)
	})

	test('the seeAll slot renders under the list', () => {
		const markup = renderToStaticMarkup(
			<WalletTransactionHistoryView rows={[row()]} isLoading={false} seeAll={<a href="/wallet">See all</a>} />,
		)
		expect(markup).toContain('See all')
	})

	test('a row error is shown with the row', () => {
		const markup = renderToStaticMarkup(<WalletTransactionHistoryView rows={[row({ error: 'mint unreachable' })]} isLoading={false} />)
		expect(markup).toContain('mint unreachable')
	})
})
