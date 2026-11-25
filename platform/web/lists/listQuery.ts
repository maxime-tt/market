/**
 * platform/web/lists/listQuery.ts — the React binding for the user-lists read.
 *
 * The read logic is framework-free in `sdk/commerce/lists` (`readListsWorkflow` /
 * `readListWorkflow`); this file owns the react-query hooks and resolves the read
 * context from the platform. Private lists need a NIP-44 decrypt addressed to the
 * active signer — the context supplies it, so a surface just asks for the lists.
 */
import { isValidHexKey } from '@sdk/core/utils/utils'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { asEncryptingSigner } from '@sdk/core'
import { listsKeys } from '@sdk/core/query/queryKeyFactory'
import { readListWorkflow, readListsWorkflow, type ListReadContext, type ListRecord } from '@sdk/commerce/lists'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { getReadContext } from '@platform/web/readContext'

/** A parsed list as a surface consumes it; `event` is the raw kind-30003 event. */
export type UserList = ListRecord<NostrEventLike>

/**
 * The app-wide read port plus a NIP-44-to-self decrypt bound to the active signer.
 * Without a signer the port is returned unchanged: public lists still read, private
 * ones surface with `contentReadable: false`.
 */
function createListReadContext(): ListReadContext<NostrEventLike> {
	const context = getReadContext()
	const capability = getActiveSignerCapability()
	if (!capability) return context
	const signer = asEncryptingSigner(capability)
	return {
		...context,
		decryptToSelf: async (content) => signer.decrypt(await capability.getPublicKey(), content),
	}
}

export const fetchListsByPubkey = async (pubkey: string): Promise<UserList[]> => {
	if (!isValidHexKey(pubkey)) return []
	return readListsWorkflow(createListReadContext(), pubkey)
}

export const fetchListByCoordinate = async (pubkey: string, dTag: string): Promise<UserList | null> => {
	if (!isValidHexKey(pubkey) || !dTag) return null
	return readListWorkflow(createListReadContext(), pubkey, dTag)
}

export const listsByPubkeyQueryOptions = (pubkey: string) =>
	queryOptions({
		queryKey: listsKeys.byPubkey(pubkey),
		queryFn: () => fetchListsByPubkey(pubkey),
		enabled: isValidHexKey(pubkey),
		refetchOnMount: 'always',
	})

export const listByCoordinateQueryOptions = (pubkey: string, dTag: string) =>
	queryOptions({
		queryKey: listsKeys.byATag(pubkey, dTag),
		queryFn: () => fetchListByCoordinate(pubkey, dTag),
		enabled: isValidHexKey(pubkey) && dTag.length > 0,
	})

/** The current user's lists, both classes. */
export const useLists = (pubkey: string | undefined) => {
	const key = pubkey ?? ''
	return useQuery({ ...listsByPubkeyQueryOptions(key), enabled: !!pubkey && isValidHexKey(key) })
}

/** One list by `d`, or null while absent/deleted. */
export const useList = (pubkey: string | undefined, dTag: string | undefined) => {
	const key = pubkey ?? ''
	const d = dTag ?? ''
	return useQuery({ ...listByCoordinateQueryOptions(key, d), enabled: !!pubkey && !!dTag && isValidHexKey(key) })
}
