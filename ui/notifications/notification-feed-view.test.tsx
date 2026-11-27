import { describe, expect, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NotificationFeedView, type NotificationFeedViewProps } from './notification-feed-view'

const renderLink = (href: string, children: ReactNode, className: string) =>
	createElement('a', { href, className, 'data-router': 'true' }, children)

const base: NotificationFeedViewProps = {
	depth: 'screen',
	filters: [
		{ id: 'all', label: 'All', count: 2 },
		{ id: 'orders', label: 'Orders', count: 0 },
	],
	activeFilter: 'all',
	onFilterChange: () => {},
	rows: [],
	renderLink,
}

const render = (props: Partial<NotificationFeedViewProps>) =>
	renderToStaticMarkup(createElement(NotificationFeedView, { ...base, ...props }))

describe('NotificationFeedView', () => {
	test('chips mark the active filter and show only non-zero counts', () => {
		const markup = render({})
		expect(markup).toContain('data-testid="notification-filter-all" data-active="true"')
		expect(markup).toContain('data-testid="notification-filter-count-all"')
		expect(markup).not.toContain('data-testid="notification-filter-count-orders"')
	})

	test('renders the three action kinds: router link, external link, button with pending state', () => {
		const markup = render({
			rows: [
				{
					id: 'r1',
					category: 'shipping',
					title: 'Shipment shipped',
					body: 'DHL',
					timeLabel: '5m',
					unread: true,
					actions: [
						{ id: 'received', label: 'Mark received', primary: true, kind: 'button', pending: true },
						{ id: 'track', label: 'Track', primary: false, kind: 'external', href: 'https://t.example/' },
						{ id: 'view-order', label: 'View order', primary: false, kind: 'link', href: '/dashboard/orders/o' },
					],
				},
			],
		})
		expect(markup).toContain('data-unread="true"')
		expect(markup).toMatch(/<button[^>]*data-testid="notification-action-received"[^>]*disabled/)
		expect(markup).toContain('aria-busy="true"')
		expect(markup).toMatch(/<a href="https:\/\/t\.example\/" target="_blank" rel="noopener noreferrer"/)
		expect(markup).toContain('data-router="true"')
		expect(markup).toContain('href="/dashboard/orders/o"')
	})

	test('actions sit in their own right-aligned column, after the text', () => {
		const markup = render({
			rows: [
				{
					id: 'r2',
					category: 'messages',
					title: 'Message',
					timeLabel: 'now',
					unread: false,
					actions: [{ id: 'reply', label: 'Reply', primary: true, kind: 'link', href: '/messages/x' }],
				},
			],
		})
		expect(markup).toMatch(/<\/span><\/div><\/div><div data-testid="notification-actions-r2" class="[^"]*justify-end/)
	})

	test('relay text is rendered as text, never as markup', () => {
		const markup = render({
			rows: [
				{
					id: 'x',
					category: 'messages',
					title: 'Message',
					body: '<img src=x onerror=alert(1)>',
					timeLabel: 'now',
					unread: false,
					actions: [],
				},
			],
		})
		expect(markup).not.toContain('<img')
		expect(markup).toContain('&lt;img')
	})

	test('empty state is centred both ways, as the cart’s is', () => {
		const markup = render({})
		expect(markup).toMatch(/data-testid="notifications-empty" class="[^"]*flex-1[^"]*items-center[^"]*justify-center/)
	})

	test('empty state names the active filter', () => {
		expect(render({ activeFilter: 'orders' })).toContain('No orders notifications')
		expect(render({})).toContain('Nothing new')
	})

	test('the screen shows the ledger total; the panel shows hidden rows instead', () => {
		expect(render({ totalUnseen: 4 })).toContain('data-testid="notifications-total">4<')
		const panel = render({ depth: 'panel', totalUnseen: 4, hiddenCount: 2 })
		expect(panel).not.toContain('notifications-total')
		expect(panel).toContain('2 more')
	})
})
