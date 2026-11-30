import { describe, expect, test } from 'bun:test'
import { AdminManagerImpl } from './AdminManager'

const OWNER = 'a'.repeat(64)
const ADMIN = 'b'.repeat(64)
const OTHER = 'c'.repeat(64)
const list = (...pubkeys: string[]) => ({
	id: 'x',
	pubkey: 'd'.repeat(64),
	created_at: 1,
	kind: 30000,
	content: '',
	sig: '',
	tags: [['d', 'admins'], ...pubkeys.map((p) => ['p', p])],
})

describe('AdminManager owner', () => {
	test('an admin list that leaves out the owner does not drop them', () => {
		const admins = new AdminManagerImpl()
		admins.setOwner(OWNER)
		admins.updateFromEvent(list(ADMIN))
		expect(admins.isAdmin(OWNER)).toBe(true)
		expect(admins.isAdmin(ADMIN)).toBe(true)
		expect(admins.isAdmin(OTHER)).toBe(false)
	})

	test('the owner stays when the admin list loads first', () => {
		const admins = new AdminManagerImpl()
		admins.updateFromEvent(list(ADMIN))
		admins.setOwner(OWNER)
		admins.updateFromEvent(list())
		expect(admins.isAdmin(OWNER)).toBe(true)
		expect(admins.isAdmin(ADMIN)).toBe(false)
		expect([...admins.getAdmins()]).toEqual([OWNER])
	})

	test('a bad owner key is refused', () => {
		expect(() => new AdminManagerImpl().setOwner('npub1nope')).toThrow()
	})
})
