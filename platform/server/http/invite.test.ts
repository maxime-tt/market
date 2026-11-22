import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import { isUrlSpaceName } from '@sdk/config/routeNames'
import { buildInvitePayload, inviteNamesRequest, inviteRoutes, renderInviteMeta, renderInvitePayload, resolveInviteRequest } from './invite'

const ALICE = 'a'.repeat(64)
const BOB = 'b'.repeat(64)

const lookups = {
	nip05: (name: string) => (name === 'alice' ? ALICE : null),
	vanity: (name: string) => (name === 'bobshop' ? BOB : null),
	namesFor: (pubkey: string) => ({ nip05: pubkey === ALICE ? 'alice' : null, vanity: pubkey === BOB ? 'bobshop' : null }),
}

describe('invite payload', () => {
	test('resolves @name from the in-memory registries', () => {
		expect(buildInvitePayload('join', '@alice', undefined, lookups)).toEqual({
			prefix: 'join',
			ref: '@alice',
			pubkey: ALICE,
			name: 'alice',
			cause: null,
		})
		expect(buildInvitePayload('join', '@bobshop', undefined, lookups)).toMatchObject({ pubkey: BOB, name: 'bobshop' })
	})

	test('an npub picks up the person’s short name', () => {
		expect(buildInvitePayload('join', nip19.npubEncode(ALICE), 'beaches', lookups)).toMatchObject({
			pubkey: ALICE,
			name: 'alice',
			cause: { author: ALICE, d: 'beaches' },
		})
	})

	test('unknown names resolve to nothing', () => {
		expect(buildInvitePayload('join', '@nobody', 'beaches', lookups)).toMatchObject({ pubkey: null, name: null, cause: null })
	})

	test('the payload cannot break out of its script tag', () => {
		const html = renderInvitePayload({ prefix: 'join', ref: '</script><script>alert(1)</script>', pubkey: null, name: null, cause: null })
		expect(html.match(/<\/script>/g)).toHaveLength(1)
	})

	test('meta is escaped', () => {
		const html = renderInviteMeta({ prefix: 'join', ref: '', pubkey: ALICE, name: 'alice', cause: null }, 'https://x/join/@alice?"')
		expect(html).toContain('@alice invited you to Plebeian')
		expect(html).toContain('&quot;')
	})
})

describe('invite API', () => {
	test('resolve', async () => {
		const ok = resolveInviteRequest(new URL('http://x/api/invite/resolve?ref=%40alice'), lookups)
		expect(ok.status).toBe(200)
		expect(await ok.json()).toMatchObject({ pubkey: ALICE })
		expect(resolveInviteRequest(new URL('http://x/api/invite/resolve?ref=%40nobody'), lookups).status).toBe(404)
	})

	test('names', async () => {
		expect(await inviteNamesRequest(new URL(`http://x/api/invite/names?pubkey=${BOB}`), lookups).json()).toEqual({
			nip05: null,
			vanity: 'bobshop',
		})
		expect(inviteNamesRequest(new URL('http://x/api/invite/names?pubkey=zz'), lookups).status).toBe(400)
	})

	test('both prefixes are routed and reserved', () => {
		const routes = Object.keys(inviteRoutes({}, () => lookups))
		for (const path of ['/join/:ref', '/join/:ref/c/:cause']) expect(routes).toContain(path)
		expect(isUrlSpaceName('join')).toBe(true)
	})
})
