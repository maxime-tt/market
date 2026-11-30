import { describe, expect, test } from 'bun:test'
import { adminGateDecision, type AdminGateInput } from './useRootRedirects'

const ready: AdminGateInput = {
	appPubkeyKnown: true,
	settingsLoaded: true,
	isAuthenticated: true,
	isAuthenticating: false,
	isAdminOrOwner: true,
}

describe('adminGateDecision (refresh on /admin/*)', () => {
	test('an admin stays', () => expect(adminGateDecision(ready)).toBe('stay'))
	test('waits while config is not loaded yet', () =>
		expect(adminGateDecision({ ...ready, appPubkeyKnown: false, isAdminOrOwner: false })).toBe('wait'))
	test('waits until the admin list has been read', () =>
		expect(adminGateDecision({ ...ready, settingsLoaded: false, isAdminOrOwner: false })).toBe('wait'))
	test('waits while a saved login is restored', () =>
		expect(adminGateDecision({ ...ready, isAuthenticating: true, isAuthenticated: false, isAdminOrOwner: false })).toBe('wait'))
	test('a signed-out visitor stays and sees the page gate', () =>
		expect(adminGateDecision({ ...ready, isAuthenticated: false, isAdminOrOwner: false })).toBe('stay'))
	test('a signed-in non-admin goes home', () => expect(adminGateDecision({ ...ready, isAdminOrOwner: false })).toBe('home'))
})
