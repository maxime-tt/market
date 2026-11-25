/**
 * platform/web/lists/listPublish.ts — the create / update / delete mutations for user lists.
 *
 * Same shape as `platform/web/wallet/walletPublish.ts` and `platform/web/collections/collectionPublish.ts`:
 * `createSignerPublishContext` + `getActiveSignerCapability()` for signing, with the publish half routed
 * through the `sdkNostrIo` seam so every relay ack is reported, plus a NIP-44-to-self `encryptToSelf`
 * for private lists. The mutations invalidate `listsKeys` on success.
 */
import { getWriteRelays } from '@platform/web/ndkPublishContext'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { asEncryptingSigner } from '@sdk/core'
import type { NostrEvent, SignerCapability } from '@sdk/core/signer'
import { createSignerPublishContext } from '@platform/web/sdkSigner'
import { createWebNostrIo } from '@platform/web/sdkNostrIo'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { listsKeys } from '@sdk/core/query/queryKeyFactory'
import {
	deleteListWorkflow,
	detectListConflict,
	publishListWorkflow,
	type ListPublishOutcome,
	type ListVisibility,
} from '@sdk/commerce/lists'
import { fetchListByCoordinate } from '@platform/web/lists/listQuery'

export interface ListFormData {
	title: string
	description?: string
	image?: string
	visibility: ListVisibility
	items: readonly string[]
}

export interface CreateListParams extends ListFormData {}

export interface UpdateListParams extends ListFormData {
	listId: string
	/** `created_at` of the version the editor loaded; a newer relay version is a conflict (R2). */
	expectedCreatedAt?: number
}

/** R3: some NIP-46 remote signers carry no NIP-44 pair — public lists work, private ones cannot. */
const PRIVATE_LIST_UNSUPPORTED_MESSAGE =
	'This signer cannot create private lists: it does not support NIP-44 encryption. Create a public list instead.'

function getPublishSigner(): SignerCapability {
	const signer = getActiveSignerCapability()
	if (!signer) throw new Error('No signer available')
	return signer
}

/** Publish through the SDK relay seam; dial once and retry once before failing closed. */
async function publishToRelays(event: NostrEvent): Promise<void> {
	if (getWriteRelays().length === 0) throw new Error('No relay is configured to publish to.')
	let outcome = await createWebNostrIo().publish(event)
	if (!outcome.acks.some((ack) => ack.accepted)) {
		// Right after sign-in the shared pool may not have dialled yet; connect once and retry once.
		await createWebNostrIo().connect()
		outcome = await createWebNostrIo().publish(event)
	}
	if (!outcome.acks.some((ack) => ack.accepted)) {
		throw new Error(
			`No relay accepted the list — ${outcome.acks.map((ack) => `${ack.url}: ${ack.message ?? ack.reason ?? 'no answer'}`).join('; ')}`,
		)
	}
}

/** R3: probe the signer before a private publish; fail with an explicit, user-facing message. */
async function resolveEncryptToSelf(
	signer: SignerCapability,
	ownerPubkey: string,
	visibility: ListVisibility,
): Promise<((plaintext: string) => Promise<string>) | undefined> {
	if (visibility !== 'private') return undefined
	const encrypting = asEncryptingSigner(signer)
	if (!(await encrypting.supportsNip44('encrypt'))) throw new Error(PRIVATE_LIST_UNSUPPORTED_MESSAGE)
	return (plaintext) => encrypting.encrypt(ownerPubkey, plaintext)
}

const toInput = (params: ListFormData) => ({
	title: params.title,
	description: params.description,
	image: params.image,
	visibility: params.visibility,
	items: params.items,
})

export const createList = async (params: CreateListParams): Promise<ListPublishOutcome<NostrEvent>> => {
	const signer = getPublishSigner()
	const ownerPubkey = await signer.getPublicKey()
	const encryptToSelf = await resolveEncryptToSelf(signer, ownerPubkey, params.visibility)
	const context = await createSignerPublishContext(signer, publishToRelays)
	return publishListWorkflow({ ...context, encryptToSelf }, toInput(params))
}

export const updateList = async (params: UpdateListParams): Promise<ListPublishOutcome<NostrEvent>> => {
	const signer = getPublishSigner()
	const ownerPubkey = await signer.getPublicKey()
	// R2: read the freshest version before clobbering it; a newer relay version is a conflict, not a merge.
	const current = await fetchListByCoordinate(ownerPubkey, params.listId)
	if (detectListConflict(current?.createdAt, params.expectedCreatedAt)) {
		throw new Error('This list was changed on another device. Reload it and try again.')
	}
	const encryptToSelf = await resolveEncryptToSelf(signer, ownerPubkey, params.visibility)
	const context = await createSignerPublishContext(signer, publishToRelays)
	return publishListWorkflow({ ...context, encryptToSelf }, toInput(params), params.listId)
}

export const deleteList = async (listId: string): Promise<boolean> => {
	const signer = getPublishSigner()
	await deleteListWorkflow(await createSignerPublishContext(signer, publishToRelays), listId)
	// The SDK read merges NIP-09 deletions through the event store, so the next lists read hides it.
	return true
}

export const useCreateListMutation = () => {
	const queryClient = useQueryClient()
	return useMutation<ListPublishOutcome<NostrEvent>, Error, CreateListParams>({
		mutationFn: createList,
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: listsKeys.all })
			toast.success('List created')
		},
		onError: (error) => toast.error(`Failed to create list: ${error.message}`),
	})
}

export const useUpdateListMutation = () => {
	const queryClient = useQueryClient()
	return useMutation<ListPublishOutcome<NostrEvent>, Error, UpdateListParams>({
		mutationFn: updateList,
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: listsKeys.all })
			toast.success('List updated')
		},
		onError: (error) => toast.error(`Failed to update list: ${error.message}`),
	})
}

export const useDeleteListMutation = () => {
	const queryClient = useQueryClient()
	return useMutation<boolean, Error, string>({
		mutationFn: deleteList,
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: listsKeys.all })
			toast.success('List deleted')
		},
		onError: (error) => toast.error(`Failed to delete list: ${error.message}`),
	})
}
