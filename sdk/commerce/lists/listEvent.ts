import { LIST_KIND, listMarkerFor, type ListVisibility } from './listConstants'
import { encodePrivatePayload, type ListMetadata } from './listPrivate'

/** Kind, content and tags of a list before signing (`created_at` comes from the publish context clock). */
export interface ListEventData {
	kind: number
	content: string
	tags: string[][]
}

export interface ListEventInput extends ListMetadata {
	/** The random `d` (D2). */
	id: string
	visibility: ListVisibility
	/** Item coordinates (`30402:<seller>:<d>` / `1440:<seller>:<d>`), in list order. */
	items: readonly string[]
	/** NIP-44 encrypt-to-self. Required when `visibility` is `private`. */
	encryptToSelf?: (plaintext: string) => Promise<string>
	/** Optional NIP-89 client tag, appended last when present. */
	clientTag?: string[]
}

/**
 * Build the kind-30003 event data for a list.
 *
 * A **public** list carries its metadata tags and its items as `a` tags, with empty content.
 * A **private** list carries ONLY `d` + the private marker publicly; its metadata and items
 * live in the NIP-44-to-self payload (D2). Signing and publishing stay in the workflow.
 */
export async function buildListEventData(input: ListEventInput): Promise<ListEventData> {
	const tags: string[][] = [
		['d', input.id],
		['l', listMarkerFor(input.visibility)],
	]

	if (input.visibility === 'public') {
		tags.push(...metadataTags(input), ...input.items.map((item): string[] => ['a', item]))
		if (input.clientTag) tags.push(input.clientTag)
		return { kind: LIST_KIND, content: '', tags }
	}

	if (!input.encryptToSelf) throw new Error('A private list requires encryptToSelf')
	const content = await input.encryptToSelf(encodePrivatePayload(input, input.items))
	if (input.clientTag) tags.push(input.clientTag)
	return { kind: LIST_KIND, content, tags }
}

/** The metadata tags of a public list, omitting empty fields. */
export function metadataTags(meta: ListMetadata): string[][] {
	const tags: string[][] = [['title', meta.title]]
	if (meta.description) tags.push(['description', meta.description])
	if (meta.image) tags.push(['image', meta.image])
	return tags
}

/** Public item coordinates (`a` tags) in published order. Private lists carry none here. */
export function readPublicListItems(tags: readonly string[][] | undefined): string[] {
	return (tags ?? []).filter((tag) => tag[0] === 'a' && tag[1]).map((tag) => tag[1])
}

/** Public metadata tags. A private list carries none (its metadata is in the encrypted payload). */
export function readListMeta(tags: readonly string[][] | undefined): ListMetadata {
	const find = (name: string) => (tags ?? []).find((tag) => tag[0] === name)?.[1]
	return { title: find('title') ?? '', description: find('description'), image: find('image') }
}

/** The `d` value of a list event, or '' when absent. */
export function readListId(tags: readonly string[][] | undefined): string {
	return (tags ?? []).find((tag) => tag[0] === 'd')?.[1] ?? ''
}

/** The `l` marker value of a list event, or undefined when it carries none. */
export function readListMarker(tags: readonly string[][] | undefined): string | undefined {
	return (tags ?? []).find((tag) => tag[0] === 'l' && tag[1])?.[1]
}
