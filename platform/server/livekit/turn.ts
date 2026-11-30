/**
 * TURN credentials for sellers who are not on the server's own network.
 *
 * LiveKit carries the seller's camera and microphone over WebRTC. On a LAN that
 * needs nothing extra, but a seller behind a home NAT cannot always be reached
 * on the advertised candidate, and a browser on a mobile network usually cannot.
 * The deployment runs its own coturn for exactly that case, and this module is
 * the half that mints the short-lived credential coturn will accept.
 *
 * The scheme is coturn's `use-auth-secret` (RFC 5766 long-term credentials with
 * a shared secret instead of a user database):
 *
 *     username   = "<expiry-unix-seconds>:<opaque-name>"
 *     credential = base64(HMAC-SHA1(secret, username))
 *
 * The secret never leaves the server and never reaches the browser: the client
 * receives only a username and credential pair that expires. The secret is read
 * from a file the service account owns (`TURN_SECRET_FILE`, mode 0600) so it is
 * never committed, never in the environment, and never typed into a transcript.
 *
 * When the file is missing or unreadable this module returns nothing and the
 * token route simply omits `iceServers`. It does **not** fall back to a default
 * or to a bundled value: a deployment that advertises TURN with a wrong secret
 * fails in a way that looks like a network problem, which is worse than having
 * no TURN at all.
 */

import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

export interface TurnConfig {
	/** ICE server URLs, e.g. `turn:turn.example.org:3478?transport=udp`. */
	urls: string[]
	/** Path to the shared secret, readable only by the service account. */
	secretFile: string
}

export interface TurnCredentials {
	urls: string[]
	/** `<expiry>:<name>` — coturn parses the expiry back out of it. */
	username: string
	credential: string
}

/**
 * Credential lifetime. Short on purpose: a leaked credential is only useful
 * until it expires, and the seller's browser re-mints on every publish. One
 * hour comfortably covers a long stream while staying well inside coturn's
 * tolerance.
 */
export const TURN_CREDENTIAL_TTL_SECONDS = 3600

/** The share of the TTL that must have elapsed before the client re-mints. */
export const TURN_CREDENTIAL_RENEW_FRACTION = 0.5

/**
 * TURN is configured only when both a URL list and a secret path are set.
 * A half-configuration is treated as "off", never as "use something else".
 */
export function turnConfigFromEnv(env: Record<string, string | undefined> = process.env): TurnConfig | null {
	const urls = (env.TURN_URLS ?? '')
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0)
	const secretFile = env.TURN_SECRET_FILE?.trim()
	if (urls.length === 0 || !secretFile) return null
	return { urls, secretFile }
}

/**
 * Read the shared secret. Returns `null` — never throws, never a default —
 * when the file is missing, empty, unreadable or holds only whitespace.
 */
export function readTurnSecret(config: TurnConfig): string | null {
	try {
		const secret = readFileSync(config.secretFile, 'utf8').trim()
		return secret.length > 0 ? secret : null
	} catch {
		return null
	}
}

/**
 * Mint one credential. `now` is injected so the value is testable and so the
 * caller's clock is the only clock: coturn compares against its own `time()`
 * with a small tolerance, and a server whose clock drifts far enough will be
 * rejected no matter how correct the HMAC is.
 */
export function mintTurnCredentials(
	config: TurnConfig,
	secret: string,
	options: { name: string; ttlSeconds?: number; now?: number },
): TurnCredentials {
	const now = options.now ?? Math.floor(Date.now() / 1000)
	const ttl = options.ttlSeconds ?? TURN_CREDENTIAL_TTL_SECONDS
	const username = `${now + ttl}:${options.name}`
	const credential = createHmac('sha1', secret).update(username).digest('base64')
	return { urls: config.urls, username, credential }
}

/**
 * The credential a seller's browser should be handed, or `null` when TURN is
 * unconfigured or its secret is unusable. The name is deliberately opaque: it
 * ends up in coturn's logs, and the pubkey is already the LiveKit identity.
 */
export function sellerTurnCredentials(
	config: TurnConfig | null,
	options: { name: string; ttlSeconds?: number; now?: number },
): TurnCredentials | null {
	if (config === null) return null
	const secret = readTurnSecret(config)
	if (secret === null) return null
	return mintTurnCredentials(config, secret, options)
}
