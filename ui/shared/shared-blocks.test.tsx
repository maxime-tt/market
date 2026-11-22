import { describe, expect, test } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup as renderBare } from 'react-dom/server'
import { TooltipProvider } from '../primitives/tooltip'
import { PriceDisplayView } from './price-display'
import { CommentButtonView, ReactionButtonView, ShareButtonView, ZapButtonView } from '../community/social-buttons'
import { TimelineEventCard } from '../orders/timeline-event-card'
import { getUserCardTitle, UserCardView } from '../nostr/user-card'

const noop = () => {}
const renderToStaticMarkup = (element: ReactElement) => renderBare(createElement(TooltipProvider, null, element))

describe('PriceDisplayView', () => {
	test('renders sats and the converted fiat price', () => {
		const markup = renderToStaticMarkup(
			createElement(PriceDisplayView, {
				priceValue: 50_000,
				originalCurrency: 'SATS',
				selectedCurrency: 'USD',
				price: { isBitcoinCurrency: true, satsValue: 50_000, fiatValue: { value: 50, currency: 'USD' } },
				isLoading: false,
			}),
		)
		expect(markup).toContain('50,000 sats')
		expect(markup).toContain('50.00 USD')
	})

	test('renders a skeleton while loading', () => {
		const markup = renderToStaticMarkup(
			createElement(PriceDisplayView, {
				priceValue: 1,
				originalCurrency: 'EUR',
				selectedCurrency: 'USD',
				price: { isBitcoinCurrency: false, satsValue: null, fiatValue: null },
				isLoading: true,
			}),
		)
		expect(markup).toContain('animate-pulse')
		expect(markup).not.toContain('EUR')
	})
})

describe('PriceDisplayView variants (ADR-0043)', () => {
	const sats = { isBitcoinCurrency: true, satsValue: 30_000, fiatValue: { value: 18.39, currency: 'USD' } }
	const base = { priceValue: 30_000, originalCurrency: 'SATS', selectedCurrency: 'USD', price: sats, isLoading: false }

	test('card is one line of sats then approximate fiat', () => {
		const markup = renderToStaticMarkup(createElement(PriceDisplayView, { ...base, variant: 'card' }))
		expect(markup).toContain('pp-price-card__sats">30,000 sats')
		expect(markup).toContain('≈ 18.39 USD')
	})

	test('hero shows the large sats figure', () => {
		const markup = renderToStaticMarkup(createElement(PriceDisplayView, { ...base, variant: 'hero', showRootCurrency: true }))
		expect(markup).toContain('pp-price-hero__sats">30,000')
		expect(markup).toContain('≈ 18.39 USD')
		expect(markup).not.toContain('Listed in SATS')
	})

	test('a sats price shows straight away while the rates load', () => {
		for (const variant of ['card', 'hero'] as const) {
			const markup = renderToStaticMarkup(
				createElement(PriceDisplayView, { ...base, isLoading: true, price: { ...sats, satsValue: null, fiatValue: null }, variant }),
			)
			expect(markup).toContain('30,000')
			expect(markup).toContain('animate-pulse')
		}
		const btc = renderToStaticMarkup(
			createElement(PriceDisplayView, { ...base, priceValue: 0.001, originalCurrency: 'BTC', isLoading: true, variant: 'card' }),
		)
		expect(btc).toContain('100,000 sats')
	})

	test('a fiat price still waits for the rates', () => {
		const markup = renderToStaticMarkup(
			createElement(PriceDisplayView, {
				...base,
				originalCurrency: 'EUR',
				isLoading: true,
				price: { isBitcoinCurrency: false, satsValue: null, fiatValue: null },
				variant: 'hero',
			}),
		)
		expect(markup).not.toContain('pp-price-hero__sats')
	})
})

describe('TimelineEventCard', () => {
	test('shows receipt amount and preimage proof', () => {
		const markup = renderToStaticMarkup(
			createElement(TimelineEventCard, {
				event: {
					id: 'r1',
					created_at: 1,
					content: '',
					tags: [
						['amount', '2100'],
						['payment', 'lightning', 'lnbc', 'pre-image'],
					],
				},
				title: 'Payment Receipt',
				icon: null,
				type: 'payment',
				timelineIndex: 2,
				onCopyPreimage: noop,
			}),
		)
		expect(markup).toContain('Paid: 2,100 sats')
		expect(markup).toContain('pre-image')
	})

	test('shows shipping status, tracking and carrier', () => {
		const markup = renderToStaticMarkup(
			createElement(TimelineEventCard, {
				event: {
					id: 's1',
					content: 'On its way',
					tags: [
						['status', 'shipped'],
						['tracking', 'TRK1'],
						['carrier', 'DHL'],
					],
				},
				title: 'Shipping Update',
				icon: null,
				type: 'shipping',
				timelineIndex: 1,
				onCopyPreimage: noop,
			}),
		)
		expect(markup).toContain('Order Shipped')
		expect(markup).toContain('TRK1')
		expect(markup).toContain('DHL')
	})
})

describe('UserCardView', () => {
	const base = {
		renderAvatar: (className: string) => createElement('span', { className, 'data-avatar': true }),
		isLoading: false,
		nip05: null,
		npub: 'npub1abcdefghijklmnopqrstuvwxyz',
	}

	test('falls back to a shortened npub title and links to the profile', () => {
		const markup = renderToStaticMarkup(createElement(UserCardView, { ...base, displayName: null, profileHref: '/profile/abc' }))
		expect(markup).toContain('npub1abcd..uvwxyz')
		expect(markup).toContain('href="/profile/abc"')
		expect(markup).toContain('h-12 w-12')
	})

	test('shows NIP-05 as subtitle and renders the host badge', () => {
		const markup = renderToStaticMarkup(
			createElement(UserCardView, {
				...base,
				displayName: 'Alice',
				nip05: 'alice@example.com',
				renderNip05Badge: () => createElement('span', null, 'badge'),
			}),
		)
		expect(markup).toContain('Alice')
		expect(markup).toContain('alice@example.com')
		expect(markup).toContain('badge')
		expect(markup).not.toContain('href=')
	})

	test('title helper prefers loading, then name, then npub', () => {
		expect(getUserCardTitle({ isProfileLoading: true, profileDisplayName: 'A', textDisplayNpub: 'n' })).toBe('Loading...')
		expect(getUserCardTitle({ isProfileLoading: false, profileDisplayName: null, textDisplayNpub: 'n' })).toBe('n')
	})
})

describe('social buttons', () => {
	test('reaction button reflects the viewer reaction', () => {
		const heart = renderToStaticMarkup(
			createElement(ReactionButtonView, { latestEmoji: '❤️', canPickEmoji: true, onPress: noop, onSelectEmoji: noop }),
		)
		const fire = renderToStaticMarkup(
			createElement(ReactionButtonView, { latestEmoji: '🔥', canPickEmoji: true, onPress: noop, onSelectEmoji: noop }),
		)
		const none = renderToStaticMarkup(
			createElement(ReactionButtonView, { latestEmoji: null, canPickEmoji: false, onPress: noop, onSelectEmoji: noop }),
		)
		expect(heart).toContain('i-heart-fill')
		expect(fire).toContain('🔥')
		expect(none).toContain('i-heart"')
	})

	test('zap button is disabled while checking or when the recipient cannot receive zaps', () => {
		const checking = renderToStaticMarkup(
			createElement(ZapButtonView, { isCheckingCapability: true, canReceiveZaps: false, isZapping: false, onPress: noop }),
		)
		const ready = renderToStaticMarkup(
			createElement(ZapButtonView, { isCheckingCapability: false, canReceiveZaps: true, isZapping: false, onPress: noop }),
		)
		expect(checking).toContain('disabled')
		expect(ready).not.toContain('disabled=""')
		expect(ready).toContain('i-lightning')
	})

	test('share and comment buttons expose their test ids', () => {
		expect(renderToStaticMarkup(createElement(ShareButtonView, { onPress: noop }))).toContain('data-testid="share-button"')
		expect(renderToStaticMarkup(createElement(CommentButtonView, { onPress: noop }))).toContain('data-testid="comment-button"')
	})
})
