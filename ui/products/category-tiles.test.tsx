import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CategoryTiles, ProductsBrowseHero, orderCategoryTiles } from './category-tiles'

const tiles = [
	{ name: 'Bitcoin', count: 2, imageUrl: 'https://img.test/b.jpg' },
	{ name: 'Art', count: 5 },
	{ name: 'Food & Drink', count: 0 },
	{ name: 'Clothing', count: 2 },
]

describe('category tiles (ADR-0043)', () => {
	test('orders by listing count and keeps the given order for ties', () => {
		expect(orderCategoryTiles(tiles).map((t) => t.name)).toEqual(['Art', 'Bitcoin', 'Clothing', 'Food & Drink'])
	})

	test('the first category gets the big tile and every tile shows its count', () => {
		const markup = renderToStaticMarkup(<CategoryTiles categories={orderCategoryTiles(tiles)} onSelect={() => {}} />)
		expect(markup.indexOf('pp-tile--big')).toBeLessThan(markup.indexOf('category-tile-bitcoin'))
		expect(markup).toContain('data-testid="category-tile-art"')
		expect(markup).toContain('data-testid="category-tile-food-drink"')
		expect(markup).toContain('5 listings')
		expect(markup).toContain('0 listings')
		expect(markup.match(/pp-tile--big/g)?.length).toBe(1)
	})

	test('says "listing" for one and uses the image when there is one', () => {
		const markup = renderToStaticMarkup(
			<CategoryTiles categories={[{ name: 'Bitcoin', count: 1, imageUrl: 'https://img.test/b.jpg' }]} onSelect={() => {}} />,
		)
		expect(markup).toContain('1 listing<')
		expect(markup).toContain('https://img.test/b.jpg')
	})

	test('marks only the active tile as pressed', () => {
		const markup = renderToStaticMarkup(<CategoryTiles categories={tiles} active="Art" onSelect={() => {}} />)
		expect(markup.match(/aria-pressed="true"/g)?.length).toBe(1)
		expect(markup).toMatch(
			/aria-pressed="true"[^>]*class="pp-tile pp-tile--active"|class="pp-tile pp-tile--active"[^>]*aria-pressed="true"/,
		)
	})

	test('clicking the active tile clears it, clicking another selects it', () => {
		const calls: Array<string | undefined> = []
		const onSelect = (name: string | undefined) => calls.push(name)
		const tree = CategoryTiles({ categories: tiles, active: 'Art', onSelect }) as any
		const buttons = (tree.props.children as any[]).flat().filter(Boolean)
		const byName = (name: string) => buttons.find((b: any) => b.key === name)
		byName('Art').props.onClick()
		byName('Clothing').props.onClick()
		expect(calls).toEqual([undefined, 'Clothing'])
	})

	test('hero keeps Start Selling', () => {
		const markup = renderToStaticMarkup(<ProductsBrowseHero onStartSelling={() => {}} />)
		expect(markup).toContain('Start Selling')
		expect(markup).toContain('<em>made.</em>')
	})
})
