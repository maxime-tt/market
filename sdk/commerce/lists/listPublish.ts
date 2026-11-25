import type { EventPublishContext } from '../../core/ports/eventPublish'
import type { SignedEventLike } from '../../core/ports/signer'
import { addressableCoordinate, deleteAddressableEvent, signAndPublish } from '../../core/publishing'
import { createListId, LIST_KIND, type ListVisibility } from './listConstants'
import { buildListEventData } from './listEvent'
import type { ListMetadata } from './listPrivate'

export interface ListPublishContext<SignedEvent extends SignedEventLike> extends EventPublishContext<SignedEvent> {
	/** NIP-44 encrypt-to-self to the author's own pubkey. Required when the list is private. */
	encryptToSelf?(plaintext: string): Promise<string>
	/** Override the random `d` generator (tests); defaults to {@link createListId}. */
	createListId?(): string
	/** Optional NIP-89 client tag, appended to the event. */
	clientTag?: string[]
}

export interface ListPublishInput extends ListMetadata {
	visibility: ListVisibility
	items: readonly string[]
}

export interface ListPublishOutcome<SignedEvent> {
	event: SignedEvent
	listId: string
	coordinate: string
}

export type ListPublishIssue = 'private-list-requires-encryption'

/** Raised when a private list is published without a NIP-44 encrypt-to-self capability (R3). */
export class ListPublishError extends Error {
	constructor(public readonly issue: ListPublishIssue) {
		super('A private list requires NIP-44 encryption (encryptToSelf)')
		this.name = 'ListPublishError'
	}
}

/**
 * Build, sign and publish a kind-30003 list. Pass `listId` to replace an existing list;
 * omit it to create one with a fresh random `d` (D2). A private list demands a
 * NIP-44-to-self capability — the host probes `supportsNip44('encrypt')` first and
 * refuses with a user-facing message when it is absent (R3).
 */
export async function publishListWorkflow<SignedEvent extends SignedEventLike>(
	context: ListPublishContext<SignedEvent>,
	input: ListPublishInput,
	listId?: string,
): Promise<ListPublishOutcome<SignedEvent>> {
	if (input.visibility === 'private' && !context.encryptToSelf) throw new ListPublishError('private-list-requires-encryption')

	const id = listId ?? context.createListId?.() ?? createListId()
	const data = await buildListEventData({
		...input,
		id,
		encryptToSelf: input.visibility === 'private' ? context.encryptToSelf : undefined,
		clientTag: context.clientTag,
	})
	const event = await signAndPublish(context, data)
	return { event, listId: id, coordinate: addressableCoordinate(LIST_KIND, context.authorPubkey, id) }
}

/** NIP-09 deletion of the author's own list (`a = 30003:<author>:<d>`). Relays may keep serving it. */
export function deleteListWorkflow<SignedEvent extends SignedEventLike>(
	context: EventPublishContext<SignedEvent>,
	listId: string,
): Promise<SignedEvent> {
	return deleteAddressableEvent(context, LIST_KIND, listId, 'List deleted')
}

/**
 * R2: a replaceable list is last-write-wins, so a stale editor that publishes over a
 * newer relay version would silently clobber it. True when the relay holds a version
 * newer than the one the editor loaded.
 */
export function detectListConflict(remoteCreatedAt: number | undefined, expectedCreatedAt: number | undefined): boolean {
	if (expectedCreatedAt === undefined || remoteCreatedAt === undefined) return false
	return remoteCreatedAt > expectedCreatedAt
}
