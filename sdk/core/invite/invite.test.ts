import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import {
	addReferralShare,
	buildCauseSupportTemplate,
	buildCauseTemplate,
	buildInvitePath,
	buildJoinedViaTemplate,
	causeCoordinate,
	causeIdFromTitle,
	championLevelFor,
	parseCause,
	parseCauseSegment,
	parseCauseSupport,
	parseInviteRef,
	parseJoinedVia,
	rankCauseChampions,
	resolveInviteRef,
	summarizeInfluence,
	type JoinedVia,
} from './invite'

const ALICE = 'a'.repeat(64)
const BOB = 'b'.repeat(64)
const CAROL = 'c'.repeat(64)
const DAVE = 'd'.repeat(64)

const signed = (pubkey: string, template: { kind: number; content: string; created_at: number; tags: string[][] }) => ({
	...template,
	pubkey,
})

describe('invite link', () => {
	test('parses @name, npub and hex', () => {
		expect(parseInviteRef('@Alice')).toEqual({ kind: 'name', name: 'alice' })
		expect(parseInviteRef('%40alice')).toEqual({ kind: 'name', name: 'alice' })
		expect(parseInviteRef(nip19.npubEncode(ALICE))).toEqual({ kind: 'pubkey', pubkey: ALICE })
		expect(parseInviteRef(ALICE.toUpperCase())).toEqual({ kind: 'pubkey', pubkey: ALICE })
	})

	test('rejects junk', () => {
		expect(parseInviteRef('alice')).toBeNull()
		expect(parseInviteRef('@')).toBeNull()
		expect(parseInviteRef('@bad name')).toBeNull()
		expect(parseInviteRef('npub1nope')).toBeNull()
		expect(parseInviteRef('%E0%A4%A')).toBeNull()
	})

	test('NIP-05 names win over web addresses', () => {
		const lookups = {
			nip05: (n: string) => (n === 'alice' ? ALICE : null),
			vanity: (n: string) => (n === 'alice' ? BOB : n === 'shop' ? BOB : null),
		}
		expect(resolveInviteRef({ kind: 'name', name: 'alice' }, lookups)).toBe(ALICE)
		expect(resolveInviteRef({ kind: 'name', name: 'shop' }, lookups)).toBe(BOB)
		expect(resolveInviteRef({ kind: 'name', name: 'nobody' }, lookups)).toBeNull()
		expect(resolveInviteRef({ kind: 'pubkey', pubkey: CAROL }, lookups)).toBe(CAROL)
	})

	test('builds both prefixes, with and without a name or cause', () => {
		expect(buildInvitePath({ pubkey: ALICE, name: 'alice' })).toBe('/21/@alice')
		expect(buildInvitePath({ prefix: '600bn', pubkey: ALICE })).toBe(`/600bn/${nip19.npubEncode(ALICE)}`)
		expect(buildInvitePath({ prefix: 'join', pubkey: ALICE, name: 'alice' })).toBe('/join/@alice')
		expect(buildInvitePath({ pubkey: ALICE, name: 'alice', cause: { author: ALICE, d: 'clean-beaches' } })).toBe(
			'/21/@alice/c/clean-beaches',
		)
		const other = buildInvitePath({ pubkey: ALICE, name: 'alice', cause: { author: BOB, d: 'trees' } })
		expect(other.startsWith('/21/@alice/c/naddr1')).toBe(true)
	})

	test('cause segments round-trip', () => {
		expect(parseCauseSegment('clean-beaches', ALICE)).toEqual({ author: ALICE, d: 'clean-beaches' })
		const naddr = nip19.naddrEncode({ kind: 30078, pubkey: BOB, identifier: 'plebeian:cause:trees' })
		expect(parseCauseSegment(naddr, ALICE)).toEqual({ author: BOB, d: 'trees' })
		// Another app's 30078 data is never mistaken for a cause.
		expect(parseCauseSegment(nip19.naddrEncode({ kind: 30078, pubkey: BOB, identifier: 'settings' }), ALICE)).toBeNull()
		expect(parseCauseSegment(nip19.naddrEncode({ kind: 1, pubkey: BOB, identifier: 'x' }), ALICE)).toBeNull()
		expect(parseCauseSegment('Not Valid!', ALICE)).toBeNull()
	})
})

describe('events', () => {
	test('joined-via round-trips and rejects self-referral', () => {
		const template = buildJoinedViaTemplate({ referrer: ALICE, cause: { author: ALICE, d: 'beaches' }, prefix: '21', now: 10 })
		expect(template.tags).toContainEqual(['p', ALICE])
		expect(template.tags).toContainEqual(['a', `30078:${ALICE}:plebeian:cause:beaches`])
		expect(parseJoinedVia(signed(BOB, template))).toEqual({
			joiner: BOB,
			referrer: ALICE,
			cause: { author: ALICE, d: 'beaches' },
			createdAt: 10,
		})
		expect(parseJoinedVia(signed(ALICE, template))).toBeNull()
		expect(parseJoinedVia(signed(BOB, { ...template, tags: template.tags.filter((t) => t[0] !== 'l') }))).toBeNull()
		expect(() => buildJoinedViaTemplate({ referrer: 'nope' })).toThrow()
	})

	test('cause round-trips', () => {
		const template = buildCauseTemplate(
			'beaches',
			{ title: ' Clean beaches ', summary: 'Pick up litter', image: 'https://x/y.jpg', goalSats: 21000 },
			5,
		)
		const cause = parseCause(signed(ALICE, template))
		expect(cause).toMatchObject({ author: ALICE, d: 'beaches', title: 'Clean beaches', goalSats: 21000, image: 'https://x/y.jpg' })
		expect(cause?.coordinate).toBe(causeCoordinate({ author: ALICE, d: 'beaches' }))
		expect(
			parseCause(
				signed(ALICE, {
					...template,
					tags: [
						['d', 'beaches'],
						['l', 'cause'],
					],
				}),
			),
		).toBeNull()
		expect(() => buildCauseTemplate('Bad Id', { title: 't', summary: '' })).toThrow()
	})

	test('ignores non-http cause images', () => {
		const template = buildCauseTemplate('x1', { title: 't', summary: '', image: 'javascript:alert(1)' })
		expect(parseCause(signed(ALICE, template))?.image).toBe('')
	})

	test('cause ids from titles', () => {
		expect(causeIdFromTitle('Save the Fowey Estuary!')).toBe('save-the-fowey-estuary')
		expect(causeIdFromTitle('!!!').startsWith('cause-')).toBe(true)
	})

	test('cause support is scoped to one cause', () => {
		const cause = { author: ALICE, d: 'beaches' }
		const template = buildCauseSupportTemplate(cause)
		expect(parseCauseSupport(signed(BOB, template), causeCoordinate(cause))).toBe(BOB)
		expect(parseCauseSupport(signed(BOB, template), causeCoordinate({ author: ALICE, d: 'other' }))).toBeNull()
	})
})

describe('influence', () => {
	const record = (joiner: string, referrer: string, createdAt = 1): JoinedVia => ({ joiner, referrer, cause: null, createdAt })

	test('two levels, no double counting, cycles ignored', () => {
		const summary = summarizeInfluence(ALICE, [
			record(BOB, ALICE),
			record(CAROL, BOB),
			record(DAVE, CAROL),
			record(ALICE, BOB),
			record(BOB, CAROL, 0),
		])
		// Bob's earliest record names Carol, so Alice brought in nobody.
		expect(summary.direct).toHaveLength(0)
		const clean = summarizeInfluence(ALICE, [record(BOB, ALICE), record(CAROL, BOB), record(DAVE, CAROL), record(ALICE, BOB)])
		expect(clean.direct.map((r) => r.joiner)).toEqual([BOB])
		expect(clean.second.map((r) => r.joiner)).toEqual([CAROL])
		expect(clean.level.id).toBe('connector')
		expect(clean.next?.id).toBe('champion')
	})

	test('levels', () => {
		expect(championLevelFor(0).level.id).toBe('newcomer')
		expect(championLevelFor(10).level.id).toBe('champion')
		expect(championLevelFor(250)).toEqual({ level: expect.objectContaining({ id: 'legend' }), next: null })
	})

	test('cause champions', () => {
		expect(rankCauseChampions([record(BOB, ALICE), record(CAROL, ALICE), record(DAVE, BOB)])).toEqual([
			{ pubkey: ALICE, count: 2 },
			{ pubkey: BOB, count: 1 },
		])
	})
})

describe('thank-you share', () => {
	test('adds on top, refuses duplicates and overflow', () => {
		const stored = [{ id: '1', pubkey: BOB, name: 'bob', percentage: 0.05 }]
		expect(addReferralShare(stored, ALICE)).toEqual([
			...stored,
			{ id: `referral-${ALICE.slice(0, 8)}`, pubkey: ALICE, name: '', percentage: 0.02 },
		])
		expect(addReferralShare(stored, BOB)).toBeNull()
		expect(addReferralShare([{ id: '1', pubkey: BOB, name: '', percentage: 0.99 }], ALICE)).toBeNull()
	})
})
