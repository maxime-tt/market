/**
 * platform/web/profiles/profileQuery.ts — the React binding for the profile reads
 * (store drain D1, slice 4).
 *
 * The profile-identifier rule (`validateProfileIdentifier`) and the framework-free identifier read
 * (`readProfileWorkflow`) moved to `sdk/core/profile`; this file owns the react-query hooks and the NDK
 * facades (by-npub, by-NIP-05, zaps, NIP-05 validation, WoT) and injects the read port. The NDK client
 * comes from `@platform/web/ndkPublishContext` (the file that already owns the `ndkActions` edge), so
 * this binding has no `platform -> src` import. The query keys are literal-identical to the pre-drain
 * values. `src/queries/profiles.tsx` is a shim over this file until E1.
 */
import { type NDKUserProfile, NDKEvent, NDKUser } from '@nostr-dev-kit/ndk'
import { NDKWoT } from '@nostr-dev-kit/wot'
import { queryOptions, useQueries, useQuery } from '@tanstack/react-query'
import { decode } from 'nostr-tools/nip19'
import {
	emptyZapCapabilityInfo,
	getNormalizedProfileDisplayName as sdkGetNormalizedProfileDisplayName,
	getNormalizedProfileNip05 as sdkGetNormalizedProfileNip05,
	getNormalizedProfilePicture as sdkGetNormalizedProfilePicture,
	isNpubIdentifier,
	isValidProfilePubkey,
	normalizeOptionalPubkey,
	normalizeOptionalString,
	readProfileWorkflow,
	summarizeZapMethods,
	validateProfileIdentifier,
	type ZapCapabilityInfo,
} from '@sdk/core/profile'
import { profileKeys } from '@sdk/core/query/queryKeyFactory'
import { getAppNdk } from '@platform/web/ndkPublishContext'
import { getCurrentPubkey } from '@platform/web/readContext'
import { resolveIndexedProfile } from '@platform/web/browse/resolveClient'

// Facade fallback (batch F2): the dashboard profile route's form state is typed by this bridge's own
// `NDKUserProfile`; re-exported here so route consumers stop importing the package directly.
export type { NDKUserProfile }

export { normalizeOptionalPubkey, normalizeOptionalString }
export type { ZapCapabilityInfo }
export type { ZapMethod } from '@sdk/core/profile'

export function getNormalizedProfileDisplayName(profile: Partial<NDKUserProfile> | null | undefined): string | null {
	return sdkGetNormalizedProfileDisplayName(profile)
}

export function getNormalizedProfileNip05(profile: Partial<NDKUserProfile> | null | undefined): string | null {
	return sdkGetNormalizedProfileNip05(profile)
}

export function getNormalizedProfilePicture(profile: Partial<NDKUserProfile> | null | undefined): string {
	return sdkGetNormalizedProfilePicture(profile)
}

/** The host's profile endpoints. Throws 'NDK not initialized' before any I/O, as the pre-drain reader did. */
const createProfileReadPort = () => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')
	return {
		fetchUser: async (identifier: string): Promise<NDKUser | null> => (await ndk.fetchUser(identifier)) ?? null,
		fetchProfile: (user: NDKUser): Promise<NDKUserProfile | null> => user.fetchProfile(),
	}
}

export const fetchProfileByNpub = async (npub: string): Promise<NDKUserProfile | null> => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')

	try {
		const user = await ndk.fetchUser(npub)
		if (!user) throw new Error('User not found')
		return await user.fetchProfile()
	} catch (e) {
		console.error('Failed to fetch profile with NDK user method', e)
		return null
	}
}

export const fetchProfileByNip05 = async (nip05: string): Promise<NDKUserProfile | null> => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')

	try {
		const user = await ndk.fetchUser(nip05)
		if (!user) throw new Error('User not found')
		return await user.fetchProfile()
	} catch (e) {
		console.error('Failed to fetch profile with NDK user method', e)
		return null
	}
}

/**
 * The pubkey a `/resolve` profile request can carry: a 64-hex key (lowercased), or
 * an npub decoded to its hex form. A nip05 or nprofile identifier has no pubkey
 * without a lookup of its own, so it keeps the relay read.
 */
function profileServicePubkey(identifier: string): string | null {
	if (isValidProfilePubkey(identifier)) return identifier.toLowerCase()
	if (!isNpubIdentifier(identifier)) return null
	try {
		const decoded = decode(identifier)
		return decoded.type === 'npub' && isValidProfilePubkey(decoded.data) ? decoded.data.toLowerCase() : null
	} catch {
		return null
	}
}

/**
 * The profile an index `found` answer carries, or null when the body is not the
 * requested author's kind-0 event.
 *
 * The service's event is untrusted: kind and author are checked here. The content
 * is parsed tolerantly — malformed metadata yields a null profile, not a throw, so
 * a broken metadata string still costs no relay read.
 */
function profileFromServiceAnswer(
	event: Record<string, unknown>,
	pubkey: string,
): { profile: NDKUserProfile | null; user: NDKUser } | null {
	if (event.kind !== 0) return null
	if (typeof event.pubkey !== 'string' || event.pubkey.toLowerCase() !== pubkey) return null

	let parsed: unknown = null
	if (typeof event.content === 'string' && event.content.length > 0) {
		try {
			parsed = JSON.parse(event.content)
		} catch {
			parsed = null
		}
	}
	const profile = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as NDKUserProfile) : null

	return { profile, user: new NDKUser({ pubkey }) }
}

export const fetchProfileByIdentifier = async (identifier: string): Promise<{ profile: NDKUserProfile | null; user: NDKUser | null }> => {
	// Reject invalid identifiers (empty, whitespace, truncated, or otherwise
	// malformed) before any relay request — ndk.fetchUser builds an NDKUser
	// whose pubkey ends up in a { kinds: [0], authors: [...] } filter, and an
	// invalid value trips NDK's strict filter validation. This accepts hex,
	// npub, nprofile, and nip05 (everything ndk.fetchUser accepts).
	//
	// Distinguish transient failures (timeout, relay errors) from genuine
	// profile absence. Transient failures must THROW so React Query treats
	// them as `isError` and retains any previously-loaded profile (see
	// `placeholderData: keepPreviousData` in ProfilePage) instead of
	// committing a null-shaped "success" that clobbers a loaded profile. Only
	// genuine absence — fetchProfile() resolved to null — returns the
	// null-shaped value. (Behavioral cases covered in profilesFetch.test.ts.)
	//
	// No preflight relay-connection check: zero connected relays is a normal
	// transient state while the app's background connect() completes. A
	// preflight throw would fail an otherwise-valid initial query before the
	// relay is ready. Instead, let the timeout (8000 ms, in `readProfileWorkflow`)
	// determine failure.
	//
	// Index-first for a pubkey or npub (ADR-0054 D8): the index knows the relay a
	// harvested kind-0 came from, which the app's own relay set may not. A `found`
	// answer is the whole read; every other verdict, a transport failure, or an
	// event that is not this author's kind-0 metadata falls through to the relay
	// read unchanged.
	const pubkey = profileServicePubkey(identifier)
	if (pubkey) {
		const answer = await resolveIndexedProfile({ pubkey }).catch(() => null)
		if (answer?.status === 'found' && answer.event) {
			const found = profileFromServiceAnswer(answer.event, pubkey)
			if (found) return found
		}
	}

	return await readProfileWorkflow(createProfileReadPort(), identifier)
}

export const profileQueryOptions = (npub: string) =>
	queryOptions({
		queryKey: profileKeys.details(npub),
		queryFn: () => fetchProfileByNpub(npub),
	})

export const profileByNip05QueryOptions = (nip05: string) =>
	queryOptions({
		queryKey: profileKeys.detailsByNip05(nip05),
		queryFn: () => fetchProfileByNip05(nip05),
	})

export const profileByIdentifierQueryOptions = (identifier: string) =>
	queryOptions({
		queryKey: profileKeys.details(identifier),
		queryFn: () => fetchProfileByIdentifier(identifier),
		// Gate at the shared factory so every consumer — hooks, route loaders,
		// and direct useQuery callers — gets the same validation. Callers that
		// need additional conditions must COMBINE (not overwrite) this base,
		// e.g. `enabled: options.enabled && myCondition`.
		enabled: validateProfileIdentifier(identifier).isValid,
	})

export const validateNip05 = async (pubkey: string): Promise<boolean | null> => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')

	try {
		const user = await ndk.fetchUser(pubkey)
		if (!user) return null

		const profile = await user.fetchProfile()
		if (!profile?.nip05) return null

		return await user.validateNip05(profile.nip05)
	} catch (e) {
		console.error('Error validating NIP-05:', e)
		return false
	}
}

export const nip05ValidationQueryOptions = (pubkey: string) =>
	queryOptions({
		queryKey: profileKeys.nip05(pubkey),
		queryFn: () => validateNip05(pubkey),
	})

// --- DATA EXTRACTION FUNCTIONS ---

export const getProfileName = ({ profile }: { profile: NDKUserProfile | null }): string => {
	return getNormalizedProfileDisplayName(profile) ?? ''
}

export const getProfileNip05 = ({ profile }: { profile: NDKUserProfile | null }): string | undefined => {
	return getNormalizedProfileNip05(profile) ?? undefined
}

// --- REACT QUERY HOOKS ---

export const useProfileName = (pubkey: string) => {
	return useQuery({
		...profileByIdentifierQueryOptions(pubkey),
		select: getProfileName,
	})
}

export const useProfileNip05 = (pubkey: string) => {
	return useQuery({
		...profileByIdentifierQueryOptions(pubkey),
		select: getProfileNip05,
	})
}

export const useProfile = (pubkey: string | undefined) => {
	const options = profileByIdentifierQueryOptions(pubkey ?? '')
	return useQuery({
		...options,
		enabled: options.enabled,
		staleTime: 5 * 60 * 1000,
		retry: 2,
	})
}

/**
 * The display names for a set of authors, in one batched read: one profile
 * query per distinct pubkey, on the same `profileKeys.details` key the
 * single-profile hook uses, so a name a card already loaded is reused rather
 * than fetched again.
 *
 * A seller with no profile (or no display name) is simply absent from the map —
 * the caller keeps its own fallback instead of rendering an empty name.
 */
export const useProfileNames = (pubkeys: readonly string[]): Map<string, string> => {
	const unique = [...new Set(pubkeys)]
	const results = useQueries({
		queries: unique.map((pubkey) => profileByIdentifierQueryOptions(pubkey)),
	})

	const names = new Map<string, string>()
	unique.forEach((pubkey, index) => {
		const name = getNormalizedProfileDisplayName(results[index]?.data?.profile)
		if (name) names.set(pubkey, name)
	})
	return names
}

export const checkZapCapability = async (event: NDKEvent | NDKUser): Promise<boolean> => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')

	const pubkey = event.pubkey
	if (!pubkey) return false

	try {
		const baseUser = event instanceof NDKUser ? event : event.author
		const userToZap = baseUser?.ndk ? baseUser : await ndk.fetchUser(pubkey)
		if (!userToZap) return false

		const zapInfo = await userToZap.getZapInfo()
		return zapInfo.size > 0
	} catch (e) {
		console.error('Failed to check zap capability:', e)
		return false
	}
}

export const zapCapabilityQueryOptions = (event: NDKEvent | NDKUser) =>
	queryOptions({
		queryKey: profileKeys.zapCapability(event.pubkey),
		queryFn: () => checkZapCapability(event),
	})

export const useZapCapability = (event: NDKEvent | NDKUser) => {
	return useQuery({
		...zapCapabilityQueryOptions(event),
		select: (data) => data,
	})
}

export const checkZapCapabilityByNpub = async (npub: string): Promise<boolean> => {
	// Guard against empty or invalid npub
	if (!isNpubIdentifier(npub)) {
		return false
	}

	try {
		const ndk = getAppNdk()
		if (!ndk) throw new Error('NDK not initialized')

		// Get user from NDK (ensures NDK instance is attached)
		const user = await ndk.fetchUser(npub)
		if (!user) return false

		// Check zap capability - get zap info directly
		const zapInfo = await user.getZapInfo()
		return zapInfo.size > 0
	} catch (error) {
		console.error('Error checking zap capability by npub:', error)
		return false
	}
}

export const getZapCapabilityInfo = async (npub: string): Promise<ZapCapabilityInfo> => {
	const defaultResult = emptyZapCapabilityInfo()

	// Guard against empty or invalid npub
	if (!isNpubIdentifier(npub)) {
		return defaultResult
	}

	try {
		const ndk = getAppNdk()
		if (!ndk) throw new Error('NDK not initialized')

		// Get user from NDK (ensures NDK instance is attached)
		const user = await ndk.fetchUser(npub)
		if (!user) return defaultResult

		// Get zap info
		const zapInfo = await user.getZapInfo()
		return summarizeZapMethods(zapInfo.keys())
	} catch (error) {
		console.error('Error getting zap capability info:', error)
		return defaultResult
	}
}

export const zapCapabilityByNpubQueryOptions = (npub: string) =>
	queryOptions({
		queryKey: profileKeys.zapCapability(npub),
		queryFn: () => checkZapCapabilityByNpub(npub),
		enabled: isNpubIdentifier(npub),
	})

export const useZapCapabilityByNpub = (npub: string) => {
	return useQuery({
		...zapCapabilityByNpubQueryOptions(npub),
		enabled: isNpubIdentifier(npub),
		select: (data) => data,
	})
}

export const zapCapabilityInfoQueryOptions = (npub: string) =>
	queryOptions({
		queryKey: [...profileKeys.zapCapability(npub), 'info'],
		queryFn: () => getZapCapabilityInfo(npub),
		enabled: isNpubIdentifier(npub),
	})

export const useZapCapabilityInfo = (npub: string) => {
	return useQuery({
		...zapCapabilityInfoQueryOptions(npub),
		enabled: isNpubIdentifier(npub),
	})
}

export const getWotScore = async (pubkey: string): Promise<number | null> => {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')
	// Identity comes from the auth machine; the NDK instance is still what `NDKWoT` needs for relay access.
	if (!getCurrentPubkey()) return null

	try {
		const wot = new NDKWoT(ndk, pubkey)
		await wot.load({
			depth: 2,
			maxFollows: 1000,
			timeout: 1000,
		})

		const score = wot.getScores([pubkey]).get(pubkey) || 0
		return score
	} catch (e) {
		console.error('Error calculating WoT score:', e)
		return null
	}
}

export const wotScoreQueryOptions = (pubkey: string) =>
	queryOptions({
		queryKey: profileKeys.wot(pubkey),
		queryFn: () => getWotScore(pubkey),
		enabled: isValidProfilePubkey(pubkey),
		retry: 2,
		retryDelay: 1000,
	})

export const useWotScore = (pubkey: string) => {
	return useQuery({
		...wotScoreQueryOptions(pubkey),
	})
}
