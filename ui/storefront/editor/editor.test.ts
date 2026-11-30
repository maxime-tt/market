/**
 * The page editor's plain-words helpers (ADR-0055): one status and one button,
 * the publish toast, the formatting bar, the link picker, "Colour one word",
 * and that every block has a card, a hint and exactly one group.
 */
import { describe, expect, test } from 'bun:test'
import { StorefrontBlockSchema } from '@sdk/commerce/storefront/storefrontPage'
import { STOREFRONT_BLOCK_GROUPS, STOREFRONT_BLOCK_GUIDE, storefrontBlockGuide } from './blockGuide'
import { defaultGoLiveNote, shouldCelebrateGoLive } from './GoLiveCelebration'
import { applyFormat, buildLink, describeLink, formatAccentTitle, parseAccentTitle } from './PlainFields'
import { storefrontPublishedMessage, storefrontPublishState } from './publishStatus'
import { gettingStartedSteps } from './gettingStarted'
import { insertReadySection, readySection, STOREFRONT_READY_SECTIONS } from './readySections'

const base = { enabled: true, live: false, hasPublished: false, dirty: true, noun: 'shop' as const }

describe('storefrontPublishState', () => {
	test('never live and shown: a draft with "Go live"', () => {
		expect(storefrontPublishState(base)).toEqual({ tone: 'draft', status: 'Draft — not live yet', action: 'Go live', canPublish: true })
	})
	test('a hidden earlier copy still counts as not live', () => {
		expect(storefrontPublishState({ ...base, hasPublished: true }).action).toBe('Go live')
	})
	test('live with edits: "Update shop" / "Update page"', () => {
		expect(storefrontPublishState({ ...base, live: true, hasPublished: true })).toMatchObject({
			tone: 'pending',
			action: 'Update shop',
			canPublish: true,
		})
		expect(storefrontPublishState({ ...base, live: true, hasPublished: true, noun: 'page' }).action).toBe('Update page')
	})
	test('live and clean: disabled "Up to date"', () => {
		expect(storefrontPublishState({ ...base, live: true, hasPublished: true, dirty: false })).toEqual({
			tone: 'live',
			status: 'Live',
			action: 'Up to date',
			canPublish: false,
		})
	})
	test('hiding a live page says so on the button', () => {
		expect(storefrontPublishState({ ...base, enabled: false, live: true, hasPublished: true })).toMatchObject({
			tone: 'pending',
			action: 'Hide shop',
			canPublish: true,
		})
	})
	test('hidden and saved: disabled "Saved"', () => {
		expect(storefrontPublishState({ ...base, enabled: false, hasPublished: true, dirty: false })).toMatchObject({
			tone: 'hidden',
			action: 'Saved',
			canPublish: false,
		})
	})
	test('hidden with edits: "Save hidden"', () => {
		expect(storefrontPublishState({ ...base, enabled: false })).toMatchObject({ tone: 'hidden', action: 'Save hidden', canPublish: true })
		expect(storefrontPublishState({ ...base, enabled: false, hasPublished: true })).toMatchObject({
			action: 'Save hidden',
			canPublish: true,
		})
	})
})

describe('storefrontPublishedMessage', () => {
	test('says what visitors see, never relays', () => {
		expect(storefrontPublishedMessage({ enabled: true, wasLive: false, noun: 'shop' }).text).toBe('Your shop is live')
		expect(storefrontPublishedMessage({ enabled: true, wasLive: true, noun: 'page' }).text).toBe('Your page is updated')
		expect(storefrontPublishedMessage({ enabled: false, wasLive: true, noun: 'shop' }).text).toBe('Your shop is hidden from visitors')
		expect(storefrontPublishedMessage({ enabled: false, wasLive: false, noun: 'shop' }).text).toBe('Saved. Hidden from visitors')
		for (const enabled of [true, false]) {
			for (const wasLive of [true, false]) expect(storefrontPublishedMessage({ enabled, wasLive, noun: 'shop' }).text).not.toMatch(/relay/i)
		}
	})
	test('hiding the home page warns that the standard home keeps showing', () => {
		const message = storefrontPublishedMessage({ enabled: false, wasLive: false, noun: 'page', isHomePage: true })
		expect(message.kind).toBe('warning')
		expect(message.text).toMatch(/Show to visitors/)
	})
})

describe('applyFormat', () => {
	test('bold and italic wrap the selection', () => {
		expect(applyFormat('make this bold', 5, 9, 'bold')).toEqual({ text: 'make **this** bold', start: 7, end: 11 })
		expect(applyFormat('a b', 2, 3, 'italic').text).toBe('a *b*')
	})
	test('with nothing selected, placeholder text is inserted and selected', () => {
		const result = applyFormat('', 0, 0, 'bold')
		expect(result.text).toBe('**bold text**')
		expect(result.text.slice(result.start, result.end)).toBe('bold text')
	})
	test('link selects the address to type over', () => {
		const result = applyFormat('see shop', 4, 8, 'link')
		expect(result.text).toBe('see [shop](https://)')
		expect(result.text.slice(result.start, result.end)).toBe('https://')
	})
	test('heading and list toggle on every touched line', () => {
		expect(applyFormat('one\ntwo', 0, 7, 'list').text).toBe('- one\n- two')
		expect(applyFormat('- one\n- two', 0, 11, 'list').text).toBe('one\ntwo')
		expect(applyFormat('intro\ntitle\nend', 7, 7, 'heading').text).toBe('intro\n## title\nend')
	})
})

describe('link picker', () => {
	test('reads hrefs back into a choice', () => {
		expect(describeLink('')).toEqual({ kind: 'none', detail: '' })
		expect(describeLink('/products')).toEqual({ kind: 'products', detail: '' })
		expect(describeLink('/?q=hand%20made')).toEqual({ kind: 'category', detail: 'hand made' })
		expect(describeLink('/?q=%E0%A4')).toEqual({ kind: 'category', detail: '%E0%A4' })
		expect(describeLink('/p/about')).toEqual({ kind: 'page', detail: '/p/about' })
		expect(describeLink('https://example.com')).toEqual({ kind: 'elsewhere', detail: 'https://example.com' })
	})
	test('builds the same hrefs the schema already accepts', () => {
		expect(buildLink('none', 'x')).toBe('')
		expect(buildLink('products', '')).toBe('/products')
		expect(buildLink('category', 'Hand Made')).toBe('/?q=hand%20made')
		expect(buildLink('category', ' ')).toBe('')
		expect(buildLink('page', 'p/about')).toBe('/p/about')
		expect(buildLink('elsewhere', ' https://example.com ')).toBe('https://example.com')
	})
	test('round-trips', () => {
		for (const href of ['/products', '/?q=art', '/p/about', 'https://example.com']) {
			const { kind, detail } = describeLink(href)
			expect(buildLink(kind, detail)).toBe(href)
		}
	})
})

describe('Colour one word', () => {
	test('parses and formats the *word* syntax', () => {
		expect(parseAccentTitle('The *fresh* drop')).toEqual({ words: ['The', 'fresh', 'drop'], accent: 1 })
		expect(parseAccentTitle('Hello *world*!')).toEqual({ words: ['Hello', 'world!'], accent: 1 })
		expect(parseAccentTitle('No accent')).toEqual({ words: ['No', 'accent'], accent: -1 })
		expect(formatAccentTitle(['Hello', 'world!'], 1)).toBe('Hello *world*!')
		expect(formatAccentTitle(['No', 'accent'], -1)).toBe('No accent')
	})
	test('only the first accent survives a round trip', () => {
		const { words, accent } = parseAccentTitle('*one* *two*')
		expect(formatAccentTitle(words, accent)).toBe('*one* two')
	})
})

// Every block the page schema accepts, read from the schema itself.
const ALL_BLOCK_TYPES = StorefrontBlockSchema.options.map((option) => option.shape.type.value as string)

describe('block guide', () => {
	test('every block has a summary and a hint', () => {
		for (const type of ALL_BLOCK_TYPES) {
			const guide = storefrontBlockGuide(type)
			expect(guide?.summary.length).toBeGreaterThan(0)
			expect(guide?.help.length).toBeGreaterThan(0)
		}
		expect(Object.keys(STOREFRONT_BLOCK_GUIDE).sort()).toEqual([...ALL_BLOCK_TYPES].sort())
		expect(storefrontBlockGuide('NotABlock')).toBeNull()
	})
	test('every block sits in exactly one group', () => {
		const grouped: string[] = STOREFRONT_BLOCK_GROUPS.flatMap((group) => group.components)
		expect(ALL_BLOCK_TYPES).toHaveLength(26)
		expect(grouped.sort()).toEqual([...ALL_BLOCK_TYPES].sort())
	})
})

describe('go-live celebration (ADR-0056)', () => {
	test('only a storefront going from not live to live, for the first time', () => {
		const base = { isStorefront: true, wasLive: false, nowLive: true, alreadyCelebrated: false }
		expect(shouldCelebrateGoLive(base)).toBe(true)
		expect(shouldCelebrateGoLive({ ...base, isStorefront: false })).toBe(false)
		expect(shouldCelebrateGoLive({ ...base, wasLive: true })).toBe(false)
		expect(shouldCelebrateGoLive({ ...base, nowLive: false })).toBe(false)
		expect(shouldCelebrateGoLive({ ...base, alreadyCelebrated: true })).toBe(false)
	})

	test('the default note names the shop and carries the link', () => {
		expect(defaultGoLiveNote('Stacker Sue', 'https://x.test/sue')).toBe(
			'Stacker Sue is open on Plebeian. Come and have a look: https://x.test/sue',
		)
		expect(defaultGoLiveNote('  ', 'https://x.test/p')).toBe('My shop is open on Plebeian. Come and have a look: https://x.test/p')
	})
})

describe('ready-made sections (ADR-0057)', () => {
	test('every block in every section passes the page schema', () => {
		for (const section of STOREFRONT_READY_SECTIONS) {
			for (const block of section.blocks) {
				const parsed = StorefrontBlockSchema.safeParse({ type: block.type, props: { ...block.props, id: 'x' } })
				if (!parsed.success) throw new Error(`${section.id}/${block.type}: ${parsed.error.message}`)
			}
		}
	})
	test('section ids are unique', () => {
		const ids = STOREFRONT_READY_SECTIONS.map((s) => s.id)
		expect(new Set(ids).size).toBe(ids.length)
	})
	test('inserts after the selected block, with fresh ids', () => {
		const content = [
			{ type: 'Hero', props: { id: 'a' } },
			{ type: 'Text', props: { id: 'b' } },
		]
		let n = 0
		const section = readySection('story')!
		const result = insertReadySection(content, section, 0, (type) => `${type}-${++n}`)
		expect(result.firstIndex).toBe(1)
		expect(result.content.map((b) => b.props.id)).toEqual(['a', 'Text-1', 'ProductGrid-2', 'b'])
		expect(section.blocks[0]!.props.id).toBeUndefined()
	})
	test('nothing selected, or a stale index: adds at the end', () => {
		const content = [{ type: 'Hero', props: { id: 'a' } }]
		expect(insertReadySection(content, readySection('auction')!, null, () => 'x').firstIndex).toBe(1)
		expect(insertReadySection(content, readySection('auction')!, 7, () => 'x').firstIndex).toBe(1)
	})
})

describe('getting-started checklist (ADR-0057)', () => {
	const empty = { blocks: [], root: { theme: 'default', palette: '' }, profileHasBanner: false, productCount: 0, live: false }
	const done = (input: Parameters<typeof gettingStartedSteps>[0]) =>
		Object.fromEntries(gettingStartedSteps(input).map((step) => [step.id, step.done]))

	test('a fresh page has nothing ticked', () => {
		expect(done(empty)).toEqual({ banner: false, product: false, colours: false, live: false })
	})
	test('banner: a hero picture, an image, or the profile banner shown in the header', () => {
		expect(done({ ...empty, blocks: [{ type: 'Hero', props: { imageUrl: 'https://x/y.jpg' } }] }).banner).toBe(true)
		expect(done({ ...empty, blocks: [{ type: 'Hero', props: { imageUrl: '' } }] }).banner).toBe(false)
		expect(done({ ...empty, blocks: [{ type: 'ProfileHeader', props: { showBanner: true } }] }).banner).toBe(false)
		expect(done({ ...empty, profileHasBanner: true, blocks: [{ type: 'ProfileHeader', props: { showBanner: true } }] }).banner).toBe(true)
		expect(done({ ...empty, profileHasBanner: true, blocks: [{ type: 'ProfileHeader', props: { showBanner: false } }] }).banner).toBe(false)
	})
	test('product: needs both a listed product and a product block', () => {
		const grid = [{ type: 'ProductGrid', props: {} }]
		expect(done({ ...empty, blocks: grid }).product).toBe(false)
		expect(done({ ...empty, productCount: 2 }).product).toBe(false)
		expect(done({ ...empty, blocks: grid, productCount: 2 }).product).toBe(true)
		expect(done({ ...empty, blocks: grid, productCount: null }).product).toBe(false)
	})
	test('colours: a theme other than the default, or a palette', () => {
		expect(done({ ...empty, root: { theme: 'bold' } }).colours).toBe(true)
		expect(done({ ...empty, root: { theme: 'default', palette: 'sunset' } }).colours).toBe(true)
	})
	test('live follows the live state', () => {
		expect(done({ ...empty, live: true }).live).toBe(true)
	})
})
