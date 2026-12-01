/**
 * `useV4vRecipientQualification.ts` — resolves each V4V split row's committed
 * lock key before a create may be submitted.
 *
 * ## What it decides, and why it is a hook
 *
 * A V4V row commits the recipient's Nostr identity key as a *paste*. The create
 * may only carry that recipient's NIP-61 lock key (`"02"`+x, from their
 * `kind:10019`), because settlement pays P2PK-locked outputs and a proof on a
 * mint the recipient never advertised is donated to the mint. The pure rule
 * (`qualifyV4vRecipient`) decides; this hook fetches the one input the rule
 * cannot (the recipient's 10019 and the chain's committed mint) and turns every
 * transport or shape failure into a named refusal.
 *
 * ## Outcomes, never throws
 *
 * Nothing here may reject into the form. A relay that cannot be read, a 10019
 * that is not shaped like one, and every rule refusal are all rows of
 * {@link V4V_QUALIFICATION_FAILURE_TEXT}. A pending read is a state, not an
 * error: the submit gate is closed until the answer arrives.
 *
 * ## The gate is real
 *
 * {@link canSubmitCreate} is the form's submit truth: the publish validator's
 * issues **and** this qualification, together. An unqualified `v4v` row disables
 * Publish and refuses submission in `handleSubmit`; it is never a warning. A
 * `validator` row is not a 10019-qualified recipient and is left untouched.
 *
 * ## No network at import
 *
 * The default source is constructed lazily on first render and reads only when
 * a row actually names a recipient; the mint read starts only when there is
 * something to qualify. A form with no split rows performs no I/O.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
	V4V_RECIPIENT_REFUSAL_TEXT,
	qualifyV4vRecipient,
	type V4vRecipientInfoEvent,
	type V4vRecipientRefusalReason,
} from '@sdk/commerce/auctions/v4vRecipient'
import type { AuctionV4vSplitRowInput } from '@sdk/commerce/auctions/auctionForm'
import type { NutzapInfoSource } from '@sdk/commerce/payments/wallet/nutzap'
import { createWebNutzapInfoSource, readCommittedAuctionMintUrl } from '@platform/web/auctions/recipientInfoSource'

/** The unit the auction layer commits today; the rule is unit-agnostic. */
export const V4V_QUALIFICATION_UNIT = 'sat'

/**
 * Every failure a row can name. The six rule refusals keep their protocol
 * names; the transport/shape failures are this wiring's own and say so.
 */
export type V4vQualificationFailureReason =
	| V4vRecipientRefusalReason
	// the pasted key is not a 64-hex x-only key (or its `"02"` compressed form)
	| 'pubkey-malformed'
	// the chain's kind-1448 terms could not be read, so no mint can be checked
	| 'mint-unavailable'
	// the recipient-info read failed before it could answer (relay/context)
	| 'info-unreachable'
	// the source answered with something that is not a readable 10019
	| 'info-event-malformed'

/**
 * The user-facing sentence each failure stands for. The six rule refusals reuse
 * the rule's own table and its `detail`; the wiring failures name the step that
 * failed and the recovery, never a key.
 */
export const V4V_QUALIFICATION_FAILURE_TEXT: Record<V4vQualificationFailureReason, string> = {
	...V4V_RECIPIENT_REFUSAL_TEXT,
	'pubkey-malformed': 'Enter the recipient’s 64-hex Nostr pubkey.',
	'mint-unavailable':
		'The chain’s committed mint could not be read, so this recipient cannot be qualified against it right now. Try again in a moment.',
	'info-unreachable': 'The recipient’s kind:10019 could not be read from the relays. Try again in a moment.',
	'info-event-malformed': 'The recipient’s kind:10019 could not be read as nutzap info, so this recipient cannot be qualified.',
}

/** One resolution, as a value. */
export type V4vRecipientOutcome =
	| { readonly ok: true; readonly lockKey: string }
	| { readonly ok: false; readonly reason: V4vQualificationFailureReason; readonly message: string }

/** What the Split tab renders for one row. */
export type V4vRecipientRowState =
	| { readonly status: 'not-applicable' }
	| { readonly status: 'pending' }
	| { readonly status: 'qualified'; readonly lockKey: string }
	| { readonly status: 'refused'; readonly reason: V4vQualificationFailureReason; readonly message: string }

const HEX_64 = /^[0-9a-f]{64}$/
const HEX_66_COMPRESSED = /^02[0-9a-f]{64}$/

/**
 * The key as the rule accepts it: 64-hex x-only, or NIP-61's `"02"`-prefixed
 * 66-hex form (a paste of the committed value passes through). `null` means the
 * paste is not a pubkey — refused by name rather than thrown by the comparator.
 */
export const normalizeRecipientPubkey = (value: string): string | null => {
	const normalized = value.trim().toLowerCase()
	return HEX_64.test(normalized) || HEX_66_COMPRESSED.test(normalized) ? normalized : null
}

/** A refusal with the standard sentence, optionally replaced by the rule's `detail`. */
const refuse = (reason: V4vQualificationFailureReason, message?: string): V4vRecipientOutcome => ({
	ok: false,
	reason,
	message: message ?? V4V_QUALIFICATION_FAILURE_TEXT[reason],
})

/** Structurally a `kind:10019`? The port promises only the shape, so a fake or a bug is caught here. */
const isInfoEventLike = (value: unknown): value is V4vRecipientInfoEvent => {
	if (typeof value !== 'object' || value === null) return false
	const event = value as Record<string, unknown>
	return (
		typeof event.id === 'string' &&
		event.id.length > 0 &&
		typeof event.pubkey === 'string' &&
		event.pubkey.length > 0 &&
		typeof event.created_at === 'number' &&
		Number.isFinite(event.created_at) &&
		Array.isArray(event.tags) &&
		event.tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'))
	)
}

/**
 * The rule, applied to one source answer. Pure and exported: the whole
 * reason-to-outcome mapping is testable without a DOM or a hook.
 */
export const qualificationOutcome = (input: {
	recipientPubkey: string
	mintUrl: string
	unit: string
	info: unknown
}): V4vRecipientOutcome => {
	if (input.info === null) return refuse('no-info-event')
	if (!isInfoEventLike(input.info)) return refuse('info-event-malformed')
	const qualification = qualifyV4vRecipient({
		recipientPubkey: input.recipientPubkey,
		auctionMintUrl: input.mintUrl,
		unit: input.unit,
		info: input.info,
	})
	return qualification.ok
		? { ok: true, lockKey: qualification.lockKey }
		: { ok: false, reason: qualification.reason, message: qualification.detail }
}

/**
 * The form's submit truth. Kept as a named function so the gate the Publish
 * button and `handleSubmit` use is the gate the tests assert, with no second
 * copy to drift.
 */
export const canSubmitCreate = (validationIssueCount: number, gate: { readonly canSubmit: boolean }): boolean =>
	validationIssueCount === 0 && gate.canSubmit

export interface UseV4vRecipientQualificationOptions {
	/** The split rows as the form holds them; only `role === 'v4v'` rows are read. */
	rows: readonly AuctionV4vSplitRowInput[]
	/**
	 * The auction's committed mint, when the caller already holds it. `undefined`
	 * reads the chain's terms (lazily, only when a row needs it); `null` means the
	 * caller knows there is none, which is a refusal, not a retry.
	 */
	auctionMintUrl?: string | null
	/** Defaults to {@link V4V_QUALIFICATION_UNIT}. */
	unit?: string
	/** Injected 10019 source (tests). Defaults to the app's relay seam. */
	source?: NutzapInfoSource
	/** Injected chain-terms read (tests). Defaults to {@link readCommittedAuctionMintUrl}. */
	readAuctionMintUrl?: () => Promise<string | null>
}

export interface UseV4vRecipientQualificationResult {
	/** The state to render for row `index`. Validator/blank rows are `not-applicable`. */
	rowState: (index: number) => V4vRecipientRowState
	/** The qualification half of the submit gate: every typed `v4v` row is qualified. */
	canSubmit: boolean
	/** At least one `v4v` row is still being read; the gate is closed either way. */
	pending: boolean
}

const cacheKeyOf = (mintUrl: string, unit: string, pubkey: string): string => `${mintUrl}\u0000${unit}\u0000${pubkey}`

export function useV4vRecipientQualification(options: UseV4vRecipientQualificationOptions): UseV4vRecipientQualificationResult {
	const rows = options.rows
	const unit = options.unit ?? V4V_QUALIFICATION_UNIT
	const providedMint = options.auctionMintUrl
	const readMint = options.readAuctionMintUrl ?? readCommittedAuctionMintUrl

	// Constructed on first render, not at import: the form must mount and render
	// with no relay configured. The source reads only when `fetchInfo` is called.
	const [defaultSource] = useState<NutzapInfoSource>(() => createWebNutzapInfoSource())
	const source = options.source ?? defaultSource

	/** One target per distinct pasted pubkey; duplicate rows share one read. */
	const targets = useMemo(() => {
		const seen = new Set<string>()
		const out: string[] = []
		for (const row of rows) {
			if (row.role !== 'v4v') continue
			const raw = row.recipientPubkey.trim().toLowerCase()
			if (raw === '' || seen.has(raw)) continue
			seen.add(raw)
			out.push(raw)
		}
		return out
	}, [rows])

	const needsQualification = targets.length > 0

	// --- the auction's committed mint --------------------------------------
	const [resolvedMint, setResolvedMint] = useState<{ readonly url: string | null } | null>(null)
	useEffect(() => {
		if (providedMint !== undefined || !needsQualification) return
		let cancelled = false
		// `Promise.resolve().then` so a synchronous throw from an injected read is a
		// named refusal too, instead of an exception inside the effect.
		void Promise.resolve()
			.then(() => readMint())
			.then((url) => {
				if (!cancelled) setResolvedMint({ url })
			})
			.catch(() => {
				if (!cancelled) setResolvedMint({ url: null })
			})
		return () => {
			cancelled = true
		}
	}, [providedMint, needsQualification, readMint])

	const mintStatus: 'idle' | 'ready' | 'unavailable' =
		providedMint !== undefined
			? providedMint === null || providedMint.trim() === ''
				? 'unavailable'
				: 'ready'
			: resolvedMint === null
				? 'idle'
				: resolvedMint.url === null || resolvedMint.url.trim() === ''
					? 'unavailable'
					: 'ready'
	const mintUrl = providedMint !== undefined ? (providedMint ?? '') : resolvedMint === null ? '' : (resolvedMint.url ?? '')

	// --- the recipient reads ----------------------------------------------
	const [outcomes, setOutcomes] = useState<ReadonlyMap<string, V4vRecipientOutcome>>(() => new Map())
	const inFlightRef = useRef(new Set<string>())
	const mountedRef = useRef(true)
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
		}
	}, [])

	useEffect(() => {
		if (mintStatus !== 'ready' || targets.length === 0) return
		for (const target of targets) {
			const pubkey = normalizeRecipientPubkey(target)
			if (pubkey === null) continue
			const key = cacheKeyOf(mintUrl, unit, pubkey)
			if (outcomes.has(key) || inFlightRef.current.has(key)) continue
			inFlightRef.current.add(key)
			// `Promise.resolve().then` so a source that throws synchronously is the
			// same named `info-unreachable` as one that rejects.
			void Promise.resolve()
				.then(() => source.fetchInfo(pubkey))
				.then(
					(info) => qualificationOutcome({ recipientPubkey: pubkey, mintUrl, unit, info }),
					() => refuse('info-unreachable'),
				)
				// A throw the rule did not classify is still a refusal to the form, never
				// a rejected promise nothing renders.
				.catch(() => refuse('info-event-malformed'))
				.then((outcome) => {
					inFlightRef.current.delete(key)
					if (!mountedRef.current) return
					setOutcomes((previous) => new Map(previous).set(key, outcome))
				})
		}
	}, [mintStatus, mintUrl, unit, targets, outcomes, source])

	const rowState = (index: number): V4vRecipientRowState => {
		const row = rows[index]
		if (row === undefined || row.role !== 'v4v') return { status: 'not-applicable' }
		if (row.recipientPubkey.trim() === '') return { status: 'not-applicable' }
		const pubkey = normalizeRecipientPubkey(row.recipientPubkey)
		if (pubkey === null) {
			return { status: 'refused', reason: 'pubkey-malformed', message: V4V_QUALIFICATION_FAILURE_TEXT['pubkey-malformed'] }
		}
		if (mintStatus === 'unavailable') {
			return { status: 'refused', reason: 'mint-unavailable', message: V4V_QUALIFICATION_FAILURE_TEXT['mint-unavailable'] }
		}
		if (mintStatus === 'idle') return { status: 'pending' }
		const outcome = outcomes.get(cacheKeyOf(mintUrl, unit, pubkey))
		if (outcome === undefined) return { status: 'pending' }
		return outcome.ok
			? { status: 'qualified', lockKey: outcome.lockKey }
			: { status: 'refused', reason: outcome.reason, message: outcome.message }
	}

	let canSubmit = true
	let pending = false
	for (let index = 0; index < rows.length; index += 1) {
		const state = rowState(index)
		if (state.status === 'refused') canSubmit = false
		if (state.status === 'pending') {
			canSubmit = false
			pending = true
		}
	}

	return { rowState, canSubmit, pending }
}