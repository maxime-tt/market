/** The NUT-11 secret data, as this module reads it. */
interface P2PKSecretData {
	tags?: Array<Array<string>>
}

function isP2PKSecret(parsed: unknown): parsed is ['P2PK', P2PKSecretData] {
	return Array.isArray(parsed) && parsed[0] === 'P2PK' && parsed[1] != null
}

/**
 * NUT-11 defines a secret as JSON text; the parse is `JSON.parse` and nothing else.
 *
 * Kept here rather than imported from `@cashu/crypto`: that package was only ever present
 * transitively through the retired NIP-60 wallet dependency, and this was its only use.
 */
function parseSecret(secret: Uint8Array | string): unknown {
	try {
		return JSON.parse(secret instanceof Uint8Array ? new TextDecoder().decode(secret) : secret)
	} catch {
		throw new Error("can't parse secret")
	}
}

export function getP2PKLocktime(secret: Uint8Array | string): number {
	const parsed = parseSecret(secret instanceof Uint8Array ? new TextDecoder().decode(secret) : secret)
	if (!isP2PKSecret(parsed)) {
		throw new Error('Invalid P2PK secret: must start with "P2PK"')
	}
	const tags = parsed[1].tags
	const locktimeTag = tags?.find((t) => t[0] === 'locktime')
	return locktimeTag && locktimeTag.length > 1 ? parseInt(locktimeTag[1], 10) : Infinity
}
