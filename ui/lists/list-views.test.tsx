import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AddToListView } from './add-to-list-view'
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
}

describe('ListManagerView', () => {
	test('renders an empty state with the create action at screen depth', () => {
		const markup = renderToStaticMarkup(createElement(ListManagerView, { lists: [], depth: 'screen', onCreate: noop }))
		expect(markup).toContain('No lists yet')
		expect(markup).toContain('data-testid="list-manager-create"')
	})

	test('hides the create/edit/delete actions at panel depth', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [publicList],
				depth: 'panel',
				onCreate: noop,
				onEdit: noop,
				onDelete: noop,
			}),
		)
		expect(markup).toContain('data-depth="panel"')
		expect(markup).not.toContain('data-testid="list-manager-create"')
		expect(markup).not.toContain('data-testid="list-card-edit-d-public"')
		expect(markup).not.toContain('data-testid="list-card-delete-d-public"')
	})

	test('renders a card with its visibility, item count and actions', () => {
		const markup = renderToStaticMarkup(
			createElement(ListManagerView, {
				lists: [publicList],
				depth: 'screen',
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
				depth: 'screen',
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
				depth: 'screen',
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

describe('AddToListView', () => {
	const options = [
		{ id: 'pub', title: 'Workshop plans', visibility: 'public' as const, containsItem: false, readable: true },
		{ id: 'has', title: 'Already here', visibility: 'public' as const, containsItem: true, readable: true },
		{ id: 'locked', title: '', visibility: 'private' as const, containsItem: false, readable: false },
	]

	test('renders the coordinate and each list as a radio option', () => {
		const markup = renderToStaticMarkup(
			createElement(AddToListView, {
				coordinate: '30402:' + 'a'.repeat(64) + ':thing',
				options,
				selectedId: 'pub',
				onSelect: noop,
				onCreateNew: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="add-to-list-coordinate"')
		expect(markup).toContain('data-testid="add-to-list-option-pub"')
		expect(markup).toContain('data-testid="add-to-list-contains-has"')
		expect(markup).toContain('data-contains="true"')
		expect(markup).toContain('data-disabled="true"')
		expect(markup).toContain('data-testid="add-to-list-new"')
	})

	test('disables the add action for an already-listed coordinate', () => {
		const markup = renderToStaticMarkup(
			createElement(AddToListView, {
				coordinate: '30402:' + 'a'.repeat(64) + ':thing',
				options,
				selectedId: 'has',
				onSelect: noop,
				onCreateNew: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(buttonTag(markup, 'add-to-list-submit')).toContain('disabled')
		expect(markup).toContain('Already added')
	})

	test('offers "New list" as the empty state', () => {
		const markup = renderToStaticMarkup(
			createElement(AddToListView, {
				coordinate: '30402:' + 'a'.repeat(64) + ':thing',
				options: [],
				selectedId: null,
				onSelect: noop,
				onCreateNew: noop,
				onSubmit: noop,
				onCancel: noop,
			}),
		)
		expect(markup).toContain('data-testid="add-to-list-new"')
		expect(markup).toContain('No lists yet')
	})
})
