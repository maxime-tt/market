import { getEventHash, verifyEvent } from 'nostr-tools'
import type { Event } from 'nostr-tools'

/** Signatures already proven good, keyed by id, pubkey and sig (ADR-0037). */
const verified = new Set<string>()
const VERIFIED_CACHE_LIMIT = 5000

/**
 * Verify a Nostr event's Schnorr signature (id, pubkey, and sig must all be
 * consistent).
 *
 * The id is always recomputed from the content, which is cheap. The Schnorr
 * check, which is not, runs once per (id, pubkey, sig): auction state is
 * re-derived on every update, so the same events used to be re-checked again
 * and again. A tampered event changes its id hash, so it can't reuse a cached pass.
 *
 * Thin seam over nostr-tools so tests can control signature-verification
 * outcomes for a single consumer without replacing the nostr-tools module
 * process-wide (bun's `mock.module` would otherwise poison every other
 * nostr-tools consumer in the same test run).
 */
export function verifyNostrEventSignature(event: Event): boolean {
	let hash: string
	try {
		hash = getEventHash(event)
	} catch {
		return false
	}
	if (hash !== event.id) return false
	const key = `${event.id}:${event.pubkey}:${event.sig}`
	if (verified.has(key)) return true
	const ok = verifyEvent(event)
	if (ok) {
		if (verified.size >= VERIFIED_CACHE_LIMIT) verified.delete(verified.values().next().value as string)
		verified.add(key)
	}
	return ok
}
