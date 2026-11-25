import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AddToListOptionRow, canAddToList, listOptionTitle } from './add-to-list-menu'
import { ListEditorView } from './list-editor-view'
import { ListDetailView } from './list-detail-view'
import { ListManagerView, type ListCardModel } from './list-manager-view'
import { formatUpdatedAt } from './relative-time'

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
	updatedAt: 1_700_000_000,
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
	})

	test('renders a card with its visibility, item count, last-modified time and actions', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [{ ...publicList, updatedAt: Math.floor(Date.now() / 1000) - 7200 }],
				onCreate: noop,
				onEdit: noop,
				onDelete: noop,
			}),
		)
		expect(markup).toContain('Workshop plans')
		expect(markup).toContain('data-testid="list-visibility-public"')
		expect(markup).toContain('data-testid="list-card-count-d-public"')
		expect(markup).toContain('3 items')
		expect(markup).toContain('data-testid="list-card-updated-d-public"')
		expect(markup).toContain('Updated 2 hours ago')
		expect(markup).toContain('data-testid="list-card-edit-d-public"')
		expect(markup).toContain('data-testid="list-card-delete-d-public"')
	})

	test('lists each member as a row whose thumbnail and link the host supplies', () => {
		const items = [
			{
				coordinate: '30402:aaa:mug',
				title: 'Mug',
				status: 'ready' as const,
				imageUrl: 'https://img.test/mug.jpg',
				href: '/products/home/mug-abc',
			},
			{
				coordinate: '1440:bbb:lot',
				title: 'Auction lot',
				subtitle: 'bbb / lot',
				status: 'ready' as const,
				href: '/auctions/lot?seller=bbb',
			},
		]
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [{ ...publicList, previewItems: items }],
				renderItemLink: (item, className, children) =>
					createElement('a', { className, href: item.href, 'data-testid': `list-item-link-${item.coordinate}` }, children),
			}),
		)

		expect(markup).toContain('data-testid="list-card-items-d-public"')
		expect(markup).toContain('data-testid="list-item-link-30402:aaa:mug"')
		expect(markup).toContain('href="/products/home/mug-abc"')
		expect(markup).toContain('href="/auctions/lot?seller=bbb"')
		expect(markup).toContain('https://img.test/mug.jpg')
		expect(markup).toContain('Mug')
		expect(markup).toContain('Auction lot')
	})

	test('collapses everything past the fourth row into a count', () => {
		const items = Array.from({ length: 7 }, (_, index) => ({
			coordinate: `30402:aaa:item${index}`,
			title: `Item ${index}`,
			status: 'ready' as const,
			href: `/products/x/item${index}`,
		}))
		const markup = renderToStaticMarkup(createElement(ListManagerView, { lists: [{ ...publicList, previewItems: items }] }))

		expect(markup.match(/Item \d/g)?.length).toBe(4)
		expect(markup).toContain('Item 3')
		expect(markup).not.toContain('Item 4')
		expect(markup).toContain('data-testid="list-card-more-d-public"')
		expect(markup).toContain('+3 more')
	})

	test('keeps an unresolved member visible but inert, never an invented link', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						previewItems: [{ coordinate: '30402:aaa:gone', title: '', status: 'missing' as const, imageUrl: 'https://img.test/stale.jpg' }],
					},
				],
			}),
		)
		expect(markup).toContain('Unavailable item')
		expect(markup).not.toContain('https://img.test/stale.jpg')
		expect(markup).not.toContain('href=')
	})

	test('opens the full view from the title, the count and the "+N more" row', () => {
		const items = Array.from({ length: 6 }, (_, index) => ({
			coordinate: `30402:aaa:item${index}`,
			title: `Item ${index}`,
			status: 'ready' as const,
		}))
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [{ ...publicList, previewItems: items }],
				onOpen: noop,
			}),
		)
		expect(markup).toContain('data-testid="list-card-open-d-public"')
		expect(buttonTag(markup, 'list-card-count-d-public')).toContain('type="button"')
		expect(buttonTag(markup, 'list-card-more-d-public')).toContain('type="button"')
	})

	test('shows a card with no members as empty rather than blank', () => {
		const markup = renderToStaticMarkup(createElement(ListManagerView, { lists: [{ ...publicList, itemCount: 0 }] }))
		expect(markup).toContain('data-testid="list-card-empty-d-public"')
		expect(markup).toContain('No items yet')
	})

	test('never renders an unreadable private list from its undecoded items', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [
					{
						...publicList,
						id: 'd-locked',
						visibility: 'private',
						contentReadable: false,
						previewItems: [
							{ coordinate: '30402:aaa:mug', title: 'Mug', status: 'ready' as const, imageUrl: 'https://img.test/secret.jpg' },
						],
					},
				],
			}),
		)
		expect(markup).toContain('data-testid="list-unreadable-notice"')
		expect(markup).not.toContain('https://img.test/secret.jpg')
		expect(markup).not.toContain('Mug')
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

describe('ListDetailView', () => {
	const many = Array.from({ length: 30 }, (_, index) => ({
		coordinate: `30402:aaa:item${index}`,
		title: `Item ${index}`,
		status: 'ready' as const,
		imageUrl: `https://img.test/${index}.jpg`,
		href: `/products/x/item${index}`,
	}))

	test('renders every member without the card cap, linked through the host', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, {
				items: many,
				contentReadable: true,
				rejectedItems: [],
				renderItemLink: (item, className, children) =>
					createElement('a', { className, href: item.href, 'data-testid': `item-link-${item.coordinate}` }, children),
			}),
		)
		expect(markup).toContain('data-testid="list-detail-items"')
		expect(markup.match(/item-link-/g)?.length).toBe(30)
		expect(markup).toContain('Item 29')
		expect(markup).toContain('href="/products/x/item29"')
		expect(markup).not.toContain('more')
	})

	test('an empty readable list says so', () => {
		const markup = renderToStaticMarkup(createElement(ListDetailView, { items: [], contentReadable: true, rejectedItems: [] }))
		expect(markup).toContain('data-testid="list-detail-empty"')
		expect(markup).toContain('No items in this list yet.')
	})

	test('an unreadable private list names the reason and shows no rows', () => {
		const markup = renderToStaticMarkup(createElement(ListDetailView, { items: [], contentReadable: false, rejectedItems: [] }))
		expect(markup).toContain('data-testid="list-detail-unreadable"')
		expect(markup).not.toContain('data-testid="list-detail-items"')
	})

	test('carries the admission refusal into the full view', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, {
				items: many.slice(0, 2),
				contentReadable: true,
				rejectedItems: [{ item: '9999:' + 'a'.repeat(64) + ':d', reason: 'unknown-item-kind' }],
			}),
		)
		expect(markup).toContain('data-testid="list-detail-rejected"')
		expect(markup).toContain('unsupported item type')
	})

	test('offers up/down beside each row but not past the ends', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, {
				items: many.slice(0, 2),
				contentReadable: true,
				rejectedItems: [],
				onMoveItem: noop,
				onRemoveItem: noop,
			}),
		)
		expect(buttonTag(markup, 'list-detail-item-up-0')).toMatch(/\sdisabled(=|\s|>)/)
		expect(buttonTag(markup, 'list-detail-item-down-0')).not.toMatch(/\sdisabled(=|\s|>)/)
		expect(buttonTag(markup, 'list-detail-item-up-1')).not.toMatch(/\sdisabled(=|\s|>)/)
		expect(buttonTag(markup, 'list-detail-item-down-1')).toMatch(/\sdisabled(=|\s|>)/)
		expect(markup).toContain('aria-label="Move Item 0 up"')
		expect(markup).toContain('aria-label="Move Item 1 down"')
		expect(markup).toContain('data-testid="list-detail-item-remove-0"')
		expect(markup).toContain('data-testid="list-detail-item-remove-1"')
		expect(markup).toContain('aria-label="Remove Item 0 from the list"')
	})

	test('renders no membership controls when the host supplies no callbacks', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, { items: many.slice(0, 2), contentReadable: true, rejectedItems: [] }),
		)
		expect(markup).not.toMatch(/list-detail-item-(up|down|remove)-/)
	})

	test('surfaces a membership update error above the other notices', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, {
				items: many.slice(0, 1),
				contentReadable: true,
				rejectedItems: [{ item: '9999:' + 'a'.repeat(64) + ':d', reason: 'unknown-item-kind' }],
				errorMessage: 'This list was changed on another device. Reload it and try again.',
			}),
		)
		const errorAt = markup.indexOf('data-testid="list-detail-error"')
		const rejectedAt = markup.indexOf('data-testid="list-detail-rejected"')
		expect(errorAt).toBeGreaterThan(-1)
		expect(errorAt).toBeLessThan(rejectedAt)
		expect(markup).toContain('This list was changed on another device')
	})

	test('keeps a missing row removable, naming it as unavailable', () => {
		const markup = renderToStaticMarkup(
			createElement(ListDetailView, {
				items: [{ coordinate: '30402:' + 'a'.repeat(64) + ':gone', title: '', status: 'missing' as const }],
				contentReadable: true,
				rejectedItems: [],
				onRemoveItem: noop,
			}),
		)
		expect(buttonTag(markup, 'list-detail-item-remove-0')).toContain('type="button"')
		expect(markup).toContain('aria-label="Remove Unavailable item from the list"')
		expect(markup).not.toMatch(/list-detail-item-(up|down)-/)
	})
})

describe('ListEditorView', () => {
	test('renders the form and disables submit while the name is empty', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'create',
				title: '',
				description: '',
				visibility: 'public',
				onChangeTitle: noop,
				onChangeDescription: noop,
				onChangeVisibility: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="list-editor-title"')
		expect(markup).toContain('data-testid="list-editor-description"')
		expect(markup).toContain('data-testid="list-editor-visibility-public"')
		expect(markup).toContain('data-testid="list-editor-visibility-private"')
		expect(markup).not.toContain('list-editor-item-')
		expect(buttonTag(markup, 'list-editor-submit')).toMatch(/\sdisabled(=|\s|>)/)
	})

	test('edits metadata only, leaving membership to the full view', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'edit',
				title: 'Workshop plans',
				description: 'keep',
				visibility: 'private',
				onChangeTitle: noop,
				onChangeDescription: noop,
				onChangeVisibility: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('value="Workshop plans"')
		expect(markup).toContain('data-testid="list-editor-description"')
		expect(markup).toContain('data-testid="list-editor-visibility-private"')
		expect(markup).not.toContain('list-editor-item-count')
		expect(markup).not.toMatch(/list-editor-item-(up|down|remove)-/)
		expect(buttonTag(markup, 'list-editor-submit')).not.toMatch(/\sdisabled(=|\s|>)/)
	})

	test('renders a save-in-flight error banner', () => {
		const markup = renderToStaticMarkup(
			createElement(ListEditorView, {
				mode: 'create',
				title: 'x',
				description: '',
				visibility: 'public',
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

describe('formatUpdatedAt', () => {
	const now = 1_700_000_000_000
	const at = (secondsAgo: number) => formatUpdatedAt(Math.floor(now / 1000) - secondsAgo, now)

	test('counts up through the coarse units, then stops at the minute', () => {
		expect(at(5)).toBe('just now')
		expect(at(600)).toBe('10 minutes ago')
		expect(at(7_200)).toBe('2 hours ago')
		expect(at(172_800)).toBe('2 days ago')
		expect(at(1_209_600)).toBe('2 weeks ago')
		expect(at(5_184_000)).toBe('2 months ago')
	})

	test('says unknown rather than inventing a date for a missing timestamp', () => {
		expect(formatUpdatedAt(0, now)).toBe('unknown')
	})
})
