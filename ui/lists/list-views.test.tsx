import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AddToListOptionRow, canAddToList, listOptionTitle } from './add-to-list-menu'
import { ListEditorView } from './list-editor-view'
import { ListManagerView, type ListCardModel } from './list-manager-view'

const noop = () => {}

/** The opening `<button>` tag carrying `data-testid`, so attribute-order differences do not matter. */
const buttonTag = (markup: string, testId: string): string =>
	markup.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? ''

const publicList: ListCardModel = {
	id: 'd-public',
	title: 'Workshop plans',
	description: 'Measurements I keep coming back to',
	visibility: 'public',
	itemCount: 3,
	contentReadable: true,
	rejectedItems: [],
	previewItems: [],
}

describe('ListManagerView', () => {
	test('renders an empty state with the create action', () => {
		const markup = renderToStaticMarkup(createElement(ListManagerView, { lists: [], onCreate: noop }))
		expect(markup).toContain('No lists yet')
		expect(markup).toContain('data-testid="list-manager-create"')
	})

	test('lays the lists out as one horizontal, snapping shelf', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [publicList, { ...publicList, id: 'd-second', title: 'Later buys' }],
				onCreate: noop,
			}),
		)
		expect(markup).toContain('data-slot="list-manager-shelf"')
		expect(markup).toContain('overflow-x-auto')
		expect(markup).toContain('snap-start')
		expect(markup).toContain('2 lists')
		expect(markup).not.toContain('grid-cols-3')
	})

	test('renders a card with its visibility, item count and actions', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [publicList],
				onCreate: noop,
				onEdit: noop,
				onDelete: noop,
			}),
		)
		expect(markup).toContain('Workshop plans')
		expect(markup).toContain('data-testid="list-visibility-public"')
		expect(markup).toContain('data-testid="list-card-count-d-public"')
		expect(markup).toContain('3 items')
		expect(markup).toContain('data-testid="list-card-edit-d-public"')
		expect(markup).toContain('data-testid="list-card-delete-d-public"')
	})

	test('previews the resolved member products as a cover mosaic', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						previewItems: [
							{ coordinate: '30402:aaa:mug', title: 'Mug', status: 'ready', imageUrl: 'https://img.test/mug.jpg' },
							{ coordinate: '30402:aaa:pot', title: 'Pot', status: 'ready', imageUrl: 'https://img.test/pot.jpg' },
							{ coordinate: '1440:bbb:lot', title: 'Auction lot', status: 'ready' },
							{ coordinate: '30402:aaa:gone', title: '', status: 'missing', imageUrl: 'https://img.test/stale.jpg' },
						],
					},
				],
			}),
		)
		expect(markup).toContain('data-testid="list-card-cover-image"')
		expect(markup).toContain('https://img.test/mug.jpg')
		expect(markup).toContain('https://img.test/pot.jpg')
		// An unresolved product contributes no image, even if the model carried one.
		expect(markup).not.toContain('https://img.test/stale.jpg')
	})

	test('gives two images the full width and pads a three-image grid', () => {
		const image = (name: string) => ({
			coordinate: `30402:aaa:${name}`,
			title: name,
			status: 'ready' as const,
			imageUrl: `https://img.test/${name}.jpg`,
		})
		const cover = (names: string[]) =>
			renderToStaticMarkup(createElement(ListManagerView, { lists: [{ ...publicList, previewItems: names.map(image) }] }))

		// Two images: one row of two, no blank cell and no second row to split the height with.
		const two = cover(['a', 'b'])
		expect(two.match(/list-card-cover-image/g)?.length).toBe(2)
		expect(two).not.toContain('grid-rows-2')
		expect(two).not.toContain('<span class="bg-surface-sunken"')

		// Three images: 2×2 with the fourth cell left as surface.
		const three = cover(['a', 'b', 'c'])
		expect(three.match(/list-card-cover-image/g)?.length).toBe(3)
		expect(three).toContain('grid-rows-2')
		expect(three).toContain('<span class="bg-surface-sunken"')
	})

	test('never paints an unreadable private list from its undecoded items', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						id: 'd-locked',
						visibility: 'private',
						contentReadable: false,
						previewItems: [{ coordinate: '30402:aaa:mug', title: 'Mug', status: 'ready', imageUrl: 'https://img.test/secret.jpg' }],
					},
				],
			}),
		)
		expect(markup).toContain('data-testid="list-unreadable-notice"')
		expect(markup).not.toContain('https://img.test/secret.jpg')
	})

	test('surfaces rejected items as a notice instead of rendering them (R9)', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						itemCount: 1,
						rejectedItems: [
							{ item: '30402:not-hex:d', reason: 'invalid-author' },
							{ item: '9999:' + 'a'.repeat(64) + ':d', reason: 'unknown-item-kind' },
						],
					},
				],
			}),
		)
		expect(markup).toContain('data-testid="list-rejected-notice"')
		expect(markup).toContain('2 item(s) not shown')
		expect(markup).toContain('invalid author key')
		expect(markup).toContain('unsupported item type')
	})

	test('labels an unreadable private list rather than showing it as empty', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						id: 'd-private',
						title: '',
						visibility: 'private',
						itemCount: 0,
						contentReadable: false,
					},
				],
			}),
		)
		expect(markup).toContain('data-testid="list-unreadable-notice"')
		expect(markup).toContain('Private list')
		expect(markup).toContain('data-testid="list-visibility-private"')
	})
})

describe('ListEditorView', () => {
	const items = [
		{ coordinate: '30402:' + 'a'.repeat(64) + ':first', title: 'First product', status: 'ready' as const },
		{ coordinate: '1440:' + 'b'.repeat(64) + ':lot', title: 'Auction lot', status: 'ready' as const },
	]

	test('renders the form and disables submit while the name is empty', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'create',
				title: '',
				description: '',
				visibility: 'public',
				items: [],
				onChangeTitle: noop,
				onChangeDescription: noop,
				onChangeVisibility: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="list-editor-title"')
		expect(markup).toContain('data-testid="list-editor-visibility-public"')
		expect(markup).toContain('data-testid="list-editor-visibility-private"')
		expect(markup).toContain('No items yet')
		expect(buttonTag(markup, 'list-editor-submit')).toContain('disabled')
	})

	test('renders ordered membership with reorder and remove controls', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'edit',
				title: 'Workshop plans',
				description: 'keep',
				visibility: 'private',
				items,
				onChangeTitle: noop,
				onChangeDescription: noop,
				onChangeVisibility: noop,
				onRemoveItem: noop,
				onMoveItem: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="list-editor-item-0"')
		expect(markup).toContain('data-testid="list-editor-item-1"')
		expect(markup).toContain('data-testid="list-editor-item-remove-0"')
		expect(markup).toContain('data-testid="list-editor-item-up-1"')
		expect(markup).toContain('data-testid="list-editor-item-down-0"')
		expect(markup).toContain('2 items')
	})

	test('renders a save-in-flight error banner', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'create',
				title: 'x',
				description: '',
				visibility: 'public',
				items: [],
				errorMessage: 'Failed to create list: offline',
				onChangeTitle: noop,
				onChangeDescription: noop,
				onChangeVisibility: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="list-editor-error"')
		expect(markup).toContain('Failed to create list: offline')
	})
})

describe('AddToListMenu', () => {
	const options = [
		{ id: 'pub', title: 'Workshop plans', visibility: 'public' as const, containsItem: false, readable: true },
		{ id: 'has', title: 'Already here', visibility: 'public' as const, containsItem: true, readable: true },
		{ id: 'locked', title: '', visibility: 'private' as const, containsItem: false, readable: false },
	]

	test('only a readable list that does not already hold the item can take it', () => {
		expect(canAddToList(options[0])).toBe(true)
		expect(canAddToList(options[1])).toBe(false)
		expect(canAddToList(options[2])).toBe(false)
	})

	test('names an unreadable private list instead of leaving the option blank', () => {
		expect(listOptionTitle(options[2])).toBe('Private list')
	})

	test('tells the user why an option cannot be used', () => {
		const already = renderToStaticMarkup(createElement(AddToListOptionRow, { option: options[1] }))
		expect(already).toContain('Already in this list')
		expect(already).toContain('data-testid="add-to-list-reason-has"')

		const locked = renderToStaticMarkup(createElement(AddToListOptionRow, { option: options[2] }))
		expect(locked).toContain('Could not read this private list.')
		expect(locked).toContain('Private')
	})

	test('an addable option carries its name and its visibility', () => {
		const markup = renderToStaticMarkup(createElement(AddToListOptionRow, { option: options[0] }))
		expect(markup).toContain('Workshop plans')
		expect(markup).toContain('Public')
		expect(markup).not.toContain('add-to-list-reason-pub')
	})
})
