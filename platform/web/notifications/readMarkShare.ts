/**
 * platform/web/notifications/readMarkShare.ts — the shared read-marks blob (ADR-0073), pure.
 *
 * One kind-30078 event per user, `d` = `plebeian:read-marks`, content NIP-44 encrypted to the user's own key:
 * `{"v":1,"marks":{"<stream>":<unix seconds>}}`. Marks only rise, so merging is a per-stream max and the order
 * of writes never matters. The Plebeian Signer (1.3.0) reads and writes the same blob.
 */

export const READ_MARKS_KIND = 30078
export const READ_MARKS_D_TAG = 'plebeian:read-marks'
/** At most this many streams are kept; family marks (no `:`) always survive, the oldest subject marks go first. */
export const READ_MARKS_MAX_STREAMS = 400

export type MarkMap = Record<string, number>

const isMark = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** Per-stream max of any number of mark maps. */
export function mergeMarks(...maps: ReadonlyArray<Readonly<MarkMap> | null | undefined>): MarkMap {
	const out: MarkMap = {}
	for (const map of maps) {
		if (!map) continue
		for (const [stream, at] of Object.entries(map)) {
			if (!stream || !isMark(at)) continue
			const whole = Math.floor(at)
			if (whole > (out[stream] ?? 0)) out[stream] = whole
		}
	}
	return out
}

/** Keep every family mark and the newest subject marks, up to the cap. */
export function capMarks(marks: Readonly<MarkMap>, max = READ_MARKS_MAX_STREAMS): MarkMap {
	const entries = Object.entries(marks)
	if (entries.length <= max) return { ...marks }
	const families = entries.filter(([stream]) => !stream.includes(':'))
	const subjects = entries.filter(([stream]) => stream.includes(':')).sort((a, b) => b[1] - a[1])
	return Object.fromEntries([...families, ...subjects.slice(0, Math.max(0, max - families.length))])
}

/** True when `next` raises at least one stream above `base`. */
export function raisesAny(next: Readonly<MarkMap>, base: Readonly<MarkMap>): boolean {
	return Object.entries(next).some(([stream, at]) => at > (base[stream] ?? 0))
}

/** The plaintext for the blob. */
export function encodeMarks(marks: Readonly<MarkMap>): string {
	return JSON.stringify({ v: 1, marks: capMarks(mergeMarks(marks)) })
}

/** Parse a decrypted blob. Anything malformed reads as no marks, never a throw. */
export function decodeMarks(plaintext: string): MarkMap {
	try {
		const parsed = JSON.parse(plaintext) as { v?: unknown; marks?: unknown }
		if (parsed?.v !== 1 || !parsed.marks || typeof parsed.marks !== 'object') return {}
		return mergeMarks(parsed.marks as MarkMap)
	} catch {
		return {}
	}
}

/** The event template for a blob, before signing. No `p` tag, so relays learn nothing about counterparties. */
export function readMarksTemplate(ciphertext: string, createdAt: number) {
	return { kind: READ_MARKS_KIND, content: ciphertext, created_at: createdAt, tags: [['d', READ_MARKS_D_TAG]] }
}

/** The filter for one user's blob. */
export function readMarksFilter(pubkey: string) {
	return { kinds: [READ_MARKS_KIND], authors: [pubkey], '#d': [READ_MARKS_D_TAG], limit: 3 }
}
