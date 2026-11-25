/**
 * Public metadata of a list. On a public list these live in `tags`; on a private list
 * they live in the NIP-44-to-self payload. `title` is the only field the build API
 * requires; the rest are omitted when empty.
 */
export interface ListMetadata {
	title: string
	description?: string
	image?: string
}

/** A decoded private payload: the same metadata + item set a public list carries in `tags`. */
export interface PrivateListPayload {
	meta: ListMetadata
	items: string[]
}

/**
 * NIP-51 private payload: a JSON array of tag arrays, exactly the shape a public list
 * carries in `tags`. Pure JSON — this function holds no cryptography; the caller
 * NIP-44-encrypts the returned string to the author's own key.
 */
export function encodePrivatePayload(meta: ListMetadata, items: readonly string[]): string {
	const tags: string[][] = []
	if (meta.title) tags.push(['title', meta.title])
	if (meta.description) tags.push(['description', meta.description])
	if (meta.image) tags.push(['image', meta.image])
	for (const item of items) tags.push(['a', item])
	return JSON.stringify(tags)
}

/**
 * Decode a decrypted private payload. Returns null when the plaintext is not a
 * tag-array payload (malformed JSON, not an array, or an entry that is not an array
 * of strings) — a failed decode is never thrown at the caller.
 */
export function decodePrivatePayload(plaintext: string): PrivateListPayload | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(plaintext)
	} catch {
		return null
	}
	if (!Array.isArray(parsed)) return null
	if (!parsed.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'))) return null
	const tags = parsed as string[][]
	const first = (name: string) => tags.find((tag) => tag[0] === name)?.[1]
	return {
		meta: { title: first('title') ?? '', description: first('description'), image: first('image') },
		items: tags.filter((tag) => tag[0] === 'a' && tag[1]).map((tag) => tag[1]),
	}
}
