/**
 * platform/web/browse/resolveClient.ts — the browser's client for the
 * RabbitHole `/resolve` endpoint (ADR-0054, P2).
 *
 * The client runs in the browser and the service binds loopback on the
 * SERVER's box, so the request goes to the same-origin proxy the server mounts
 * at {@link RESOLVE_PROXY_PATH} — never to `127.0.0.1:7711`. The proxy is
 * mounted only when the instance selects the `rabbithole` provider; when it is
 * absent the request fails and callers fall back to their relay scans.
 *
 * One request, one bounded wait, no retries: `/resolve` is an accelerator in
 * front of the local scans, and a slow or broken service must cost at most its
 * own deadline, never a queue of retries. The response is validated before it
 * is handed out: relay/service JSON is untrusted data.
 */

import { z } from 'zod'

/** The statuses the service contract defines. Four verdicts, never collapsed. */
export const RESOLVE_STATUSES = ['found', 'absent', 'unknown', 'not_indexed'] as const

export type ResolveStatus = (typeof RESOLVE_STATUSES)[number]

/** The same-origin path the server proxy mounts (and the only base the browser posts to). */
export const RESOLVE_PROXY_PATH = '/api/resolve'

/** The browser's whole-request deadline: the service's worst case plus proxy headroom. */
export const RESOLVE_DEFAULT_TIMEOUT_MS = 9_000

export interface ResolveRelayFailure {
	relay: string
	reason: string
}

/** A `/resolve` request: a short code (with the URL hints), or a coordinate. */
export interface ResolveIndexedListingRequest {
	code?: string
	coordinate?: string
	categorySlug?: string
	titleSlug?: string
}

/** A collection request: the `30405:<pubkey>:<d>` coordinate, or the bare `d`. */
export type ResolveIndexedCollectionRequest = { coordinate: string } | { d: string }

/** A seller request: the author's 64-hex pubkey (an npub is decoded by the caller). */
export interface ResolveIndexedProfileRequest {
	pubkey: string
}

const EventObjectSchema = z.looseObject({})

const ResolveResponseSchema = z
	.object({
		status: z.enum(RESOLVE_STATUSES),
		coordinate: z.string().nullable(),
		event: EventObjectSchema.optional(),
		source: z.string().optional(),
		relaysQueried: z.array(z.string()),
		relaysAnswered: z.array(z.string()),
		relaysFailed: z.array(z.object({ relay: z.string(), reason: z.string() })),
		elapsedMs: z.number().finite(),
		/** A bare-`d` collection lookup that more than one seller holds: never guessed between. */
		ambiguous: z.boolean().optional(),
		candidates: z.array(z.string()).optional(),
	})
	// A `found` verdict without an event is a contract violation, not an absence.
	.refine((body) => body.status !== 'found' || body.event !== undefined, {
		message: '`found` requires an event',
		path: ['event'],
	})
	// An ambiguity claim must name the candidates, or the caller cannot tell what to fall back from.
	.refine((body) => body.ambiguous !== true || body.candidates !== undefined, {
		message: '`ambiguous` requires `candidates`',
		path: ['candidates'],
	})

/** The contract's response, restated exactly (parsed, never trusted raw). */
export type ResolveIndexedResponse = z.infer<typeof ResolveResponseSchema>

/** Historical name for the same envelope, kept for the listing caller that predates collections. */
export type ResolveIndexedListingResponse = ResolveIndexedResponse

export interface ResolveIndexedListingOptions {
	/** Override the same-origin path (tests, alternate mounts). */
	basePath?: string
	/** Override the whole-request deadline. */
	timeoutMs?: number
	/** Injectable fetch (tests stub this; production uses the platform fetch). */
	fetch?: typeof fetch
}

/** A malformed response, an HTTP error, a timeout, or a bad request. */
export class ResolveClientError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'ResolveClientError'
	}
}

function assertValidRequest(request: ResolveIndexedListingRequest): void {
	const hasCode = typeof request.code === 'string' && request.code.length > 0
	const hasCoordinate = typeof request.coordinate === 'string' && request.coordinate.length > 0
	if (hasCode === hasCoordinate) {
		throw new ResolveClientError('A resolve request needs exactly one of `code` or `coordinate`')
	}
	if (hasCoordinate && (request.categorySlug !== undefined || request.titleSlug !== undefined)) {
		throw new ResolveClientError('URL hints belong to a `code` request, not a `coordinate` request')
	}
}

/** A collection coordinate as the app emits it: `30405:<64-hex pubkey>:<non-empty d>`. */
const COLLECTION_COORDINATE_RE = /^30405:[0-9a-fA-F]{64}:.+$/

function assertValidCollectionRequest(request: ResolveIndexedCollectionRequest): void {
	if (!request || typeof request !== 'object') {
		throw new ResolveClientError('A collection resolve request needs a `coordinate` or a `d`')
	}
	const hasCoordinate = 'coordinate' in request
	const hasDTag = 'd' in request
	if (hasCoordinate === hasDTag) {
		throw new ResolveClientError('A collection resolve request needs exactly one of `coordinate` or `d`')
	}
	if (hasCoordinate) {
		const coordinate = request.coordinate
		if (typeof coordinate !== 'string' || !COLLECTION_COORDINATE_RE.test(coordinate)) {
			throw new ResolveClientError('A `coordinate` must be `30405:<64-hex pubkey>:<d>`')
		}
		return
	}
	if (typeof request.d !== 'string' || request.d.length === 0) {
		throw new ResolveClientError('A `d` must be a non-empty string')
	}
}

function assertValidProfileRequest(request: ResolveIndexedProfileRequest): void {
	const pubkey = request?.pubkey
	if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(pubkey)) {
		throw new ResolveClientError('A `pubkey` must be a 64-character lowercase hex key')
	}
}

/**
 * Validate the response body and return it typed. Throws {@link ResolveClientError}
 * naming the bad field, so a proxy bug is visible rather than silently read as
 * "absent".
 */
export function parseResolveResponse(body: unknown): ResolveIndexedResponse {
	const parsed = ResolveResponseSchema.safeParse(body)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		const field = issue?.path.length ? issue.path.join('.') : 'body'
		throw new ResolveClientError(`Resolve service returned an invalid ${field}: ${issue?.message ?? 'invalid body'}`)
	}
	return parsed.data
}

/**
 * The one transport every `/resolve` request shares: one POST to the same-origin
 * proxy under one deadline, one strict parse. Throws {@link ResolveClientError} on
 * an HTTP failure, timeout, invalid JSON, or a malformed body; callers treat every
 * throw as "the index could not answer" and keep their existing fallbacks.
 */
async function postResolveRequest(payload: unknown, options: ResolveIndexedListingOptions): Promise<ResolveIndexedResponse> {
	const fetchImpl = options.fetch ?? globalThis.fetch
	const path = options.basePath ?? RESOLVE_PROXY_PATH

	let response: Response
	try {
		response = await fetchImpl(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(options.timeoutMs ?? RESOLVE_DEFAULT_TIMEOUT_MS),
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new ResolveClientError(`Resolve service unreachable: ${message}`)
	}

	if (!response.ok) throw new ResolveClientError(`Resolve service answered ${response.status}`)

	let parsed: unknown
	try {
		parsed = await response.json()
	} catch {
		throw new ResolveClientError('Resolve service returned invalid JSON')
	}
	return parseResolveResponse(parsed)
}

/**
 * Resolve a code or coordinate through the index-backed service.
 *
 * Posts JSON to the same-origin proxy under one deadline. Throws
 * {@link ResolveClientError} on a bad request, HTTP failure, timeout, invalid
 * JSON, or a malformed body; callers treat every throw as "the index could not
 * answer" and keep their existing fallbacks.
 */
export async function resolveIndexedListing(
	request: ResolveIndexedListingRequest,
	options: ResolveIndexedListingOptions = {},
): Promise<ResolveIndexedResponse> {
	assertValidRequest(request)
	return await postResolveRequest(request, options)
}

/**
 * Resolve a collection (`30405`) by its coordinate or by a bare `d` tag.
 *
 * A bare `d` is not an address: when more than one seller holds it the service
 * answers `unknown` with `ambiguous: true` and the candidate coordinates, and the
 * caller must fall back to its relay query rather than pick one. Every throw and
 * every non-`found`/`absent` verdict means the same fallback.
 */
export async function resolveIndexedCollection(
	request: ResolveIndexedCollectionRequest,
	options: ResolveIndexedListingOptions = {},
): Promise<ResolveIndexedResponse> {
	assertValidCollectionRequest(request)
	return await postResolveRequest({ collection: request }, options)
}

/**
 * Resolve a seller profile (kind `0`) by its 64-hex pubkey. The service verifies
 * kind and author; a caller that gets anything but `found` keeps its relay read.
 */
export async function resolveIndexedProfile(
	request: ResolveIndexedProfileRequest,
	options: ResolveIndexedListingOptions = {},
): Promise<ResolveIndexedResponse> {
	assertValidProfileRequest(request)
	return await postResolveRequest({ profile: request }, options)
}