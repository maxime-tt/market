import { describe, expect, test } from 'bun:test'
import {
	ADMIN_PREFIX,
	BROWSE_EXPERIENCE,
	SELLER_PREFIX,
	experienceForPath,
	isSellerDoor,
	resolveExperience,
	type Experience,
	type ExperienceCapabilities,
} from './experience'

/**
 * ADR-0049 decision 2: the route decides the experience, the role only gates
 * the door. These tables pin the prefix mapping and the gate, so the frame
 * (`usesArenaChrome`), the root gate and the sidebar cannot drift apart.
 */
const NO_ROLES: ExperienceCapabilities = { isSeller: false, isAdmin: false }
const SELLER: ExperienceCapabilities = { isSeller: true, isAdmin: false }
const ADMIN: ExperienceCapabilities = { isSeller: false, isAdmin: true }

const PATH_EXPERIENCE: ReadonlyArray<readonly [pathname: string, experience: Experience]> = [
	// The three prefixes.
	['/dashboard', 'seller'],
	['/dashboard/account/profile', 'seller'],
	['/admin', 'admin'],
	['/admin/users', 'admin'],
	['/', 'browse'],
	// Boundary rule: the prefix must end at a segment, not mid-word.
	['/dashboard/', 'seller'],
	['/admin/', 'admin'],
	['/dashboardx', 'browse'],
	['/adminx', 'browse'],
	// Explicitly browse, never inferred from a prefix.
	['/preview', 'browse'],
]

const RESOLUTION: ReadonlyArray<readonly [pathname: string, capabilities: ExperienceCapabilities, experience: Experience]> = [
	// The role gates the door.
	['/admin', NO_ROLES, 'browse'],
	['/admin/users', { isSeller: true, isAdmin: false }, 'browse'],
	['/dashboard', NO_ROLES, 'browse'],
	['/dashboard/products/products', NO_ROLES, 'browse'],
	// The role opens it.
	['/dashboard', SELLER, 'seller'],
	['/dashboard/products/products', SELLER, 'seller'],
	['/admin', ADMIN, 'admin'],
	['/admin/users', ADMIN, 'admin'],
	// Browse is never gated.
	['/', NO_ROLES, 'browse'],
	['/auctions', NO_ROLES, 'browse'],
	['/preview', NO_ROLES, 'browse'],
	['/dashboardx', NO_ROLES, 'browse'],
]

describe('the prefix constants', () => {
	test('name the paths the experiences live under', () => {
		expect(SELLER_PREFIX).toBe('/dashboard')
		expect(ADMIN_PREFIX).toBe('/admin')
		expect(BROWSE_EXPERIENCE).toBe('browse')
	})
})

describe('experienceForPath', () => {
	for (const [pathname, experience] of PATH_EXPERIENCE) {
		test(`${pathname} is the ${experience} experience`, () => {
			expect(experienceForPath(pathname)).toBe(experience)
		})
	}
})

describe('resolveExperience', () => {
	for (const [pathname, capabilities, experience] of RESOLUTION) {
		const role = capabilities.isAdmin && !capabilities.isSeller ? 'an admin' : capabilities.isSeller ? 'a seller' : 'no roles'
		test(`${pathname} for ${role} is the ${experience} experience`, () => {
			expect(resolveExperience(pathname, capabilities)).toBe(experience)
		})
	}
})

describe('isSellerDoor', () => {
	test('the onboarding route and its descendants are the door', () => {
		expect(isSellerDoor('/dashboard/onboarding')).toBe(true)
		expect(isSellerDoor('/dashboard/onboarding/')).toBe(true)
		expect(isSellerDoor('/dashboard/onboarding/products/new')).toBe(true)
	})

	test('nothing else is the door', () => {
		expect(isSellerDoor('/dashboard')).toBe(false)
		expect(isSellerDoor('/dashboard/onboardingx')).toBe(false)
		expect(isSellerDoor('/onboarding')).toBe(false)
		expect(isSellerDoor('/')).toBe(false)
	})
})
