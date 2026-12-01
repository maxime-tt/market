/**
 * A NIP-98 `Authorization` header for a plugin's admin API (ADR-0060). The
 * JSON body, when there is one, is bound with a `payload` tag in the same
 * signature, so a write costs no extra signer prompt.
 */

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import type { AdminMethod } from '@platform/web/workshop/adminFetch'

export async function signNip98(url: string, method: AdminMethod, body?: string): Promise<string> {
	const tags = [
		['u', url],
		['method', method],
	]
	if (body !== undefined) tags.push(['payload', bytesToHex(sha256(new TextEncoder().encode(body)))])
	const event = await signNostrEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), tags, content: '' })
	return `Nostr ${btoa(JSON.stringify(event))}`
}
