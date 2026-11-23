import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildFaqSections, FaqView } from './faq-view'

const allIds = (displayName = 'Plebeian Market') =>
	buildFaqSections({ displayName }).flatMap((section) => section.items.map((item) => item.id))

describe('FaqView', () => {
	test('renders the title, every section heading and every question', () => {
		const markup = renderToStaticMarkup(<FaqView displayName="Plebeian Market" />)
		expect(markup).toContain('Frequently asked questions')
		expect(markup).toContain('data-slot="faq-view"')
		for (const section of buildFaqSections({ displayName: 'Plebeian Market' })) {
			expect(markup).toContain(section.title)
			for (const item of section.items) expect(markup).toContain(item.question)
		}
	})

	test('answers key safety, display currency and V4V', () => {
		const ids = allIds()
		for (const id of ['key-safety', 'currency', 'v4v']) expect(ids).toContain(id)
		expect(new Set(ids).size).toBe(ids.length)
		const markup = renderToStaticMarkup(<FaqView displayName="Plebeian Market" defaultOpen={['key-safety', 'currency', 'v4v']} />)
		expect(markup).toContain('the key never')
		expect(markup).toContain('Currency')
		expect(markup).toContain('Circular Economy')
	})

	test('uses the instance display name rather than a hard-coded brand', () => {
		const markup = renderToStaticMarkup(<FaqView displayName="Corner Shop" defaultOpen={['what-is-this']} />)
		expect(markup).toContain('What is Corner Shop?')
		expect(markup).toContain('Corner Shop is a marketplace powered by Plebeian.Market')
	})

	test('names Bitcoin, Lightning, sats and Cashu and never says "crypto"', () => {
		const markup = renderToStaticMarkup(<FaqView displayName="Plebeian Market" defaultOpen={allIds()} />)
		for (const term of ['Bitcoin', 'Lightning', 'sats', 'Cashu']) expect(markup).toContain(term)
		expect(markup.toLowerCase()).not.toContain('crypto')
	})

	test('links the support contact when the instance publishes one', () => {
		const markup = renderToStaticMarkup(
			<FaqView displayName="Plebeian Market" supportContact="help@example.com" defaultOpen={['support']} />,
		)
		expect(markup).toContain('href="mailto:help@example.com"')
	})

	test('falls back to the footer links when there is no support contact', () => {
		const markup = renderToStaticMarkup(<FaqView displayName="Plebeian Market" defaultOpen={['support']} />)
		expect(markup).not.toContain('mailto:')
		expect(markup).toContain('through the links at the bottom of the page')
	})

	test('links the instance Nostr and GitHub pages when given', () => {
		const markup = renderToStaticMarkup(
			<FaqView
				displayName="Plebeian Market"
				nostrUrl="https://example.com/nostr"
				githubUrl="https://example.com/github"
				defaultOpen={['support', 'self-hosting']}
			/>,
		)
		expect(markup).toContain('href="https://example.com/nostr"')
		expect(markup).toContain('href="https://example.com/github"')
	})

	test('merges a host className onto the root', () => {
		expect(renderToStaticMarkup(<FaqView displayName="Plebeian Market" className="mt-4" />)).toContain('mt-4')
	})

	test('treats Plebeian.Market as the flagship name', () => {
		const markup = renderToStaticMarkup(<FaqView displayName="Plebeian.Market" defaultOpen={['what-is-this']} />)
		expect(markup).toContain('New to Plebeian.Market?')
		expect(markup).toContain('Plebeian.Market is a marketplace built on Nostr')
		expect(markup).not.toContain('powered by Plebeian.Market')
	})
})
