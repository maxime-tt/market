/**
 * The arena 1440-series **read adapter** — one read seam over the four auction
 * kinds, multi-relay from the start.
 *
 * Subscribes to `1440` (create), `1441` (bid), `1445` (verdict), `1447` (state
 * commitment) on **every configured relay independently**, and turns that
 * firehose into a deduplicated, ordered, allow-list-checked projection: one
 * canonical auction per `(seller, d)`, its bids, its verdicts, and the chain
 * anchor the verdicts claim.
 *
 * Read-only. No React, no UI, no route, no publish, and — by ruling — **no
 * validator ever**: the read path is 100% Nostr (`order.md` §"The rulings";
 * `notes/REPLY-nostr-verdict-contract.md` §2, "the relay notifies, the chain
 * decides, the anchor proves"). `relay notifies` is all this module does.
 *
 * ## Where this lives, and why
 *
 * The **parse** — the gate (`decodeArenaEvent`) and the projection
 * (`projectArenaEvents`) — now lives in `sdk/commerce/auctions/arena/arenaRead.ts`
 * because `sdk/` is transport-free (`sdk/AGENTS.md`, "Read API doctrine"): the
 * seam type is `AsyncIterable<EventStreamItem<E>>`, so the pure
 * decode/validate/project half belongs there and the ContextVM live-activity
 * worker can share it. **This** file keeps only the **relay pump**
 * (`createArenaAuctionRead`) and the **web factory**
 * (`createWebArenaAuctionRead`, below) — the two parts that open relay I/O. The
 * rules that put the pump on the **data side of the read seam**, in
 * `platform/web/`:
 *
 * - `ui/AGENTS.md:18-28` — `ui/` is the component library and its hard
 *   boundary forbids `ui/` importing `@platform/…`, `nostr-tools` or
 *   `applesauce-*`; `ui/AGENTS.md:120` ("No data fetching. No `fetch`, no
 *   `useQuery`, no `useStore`"). A relay read cannot be a `ui/` module.
 * - `ui/AGENTS.md:38-41` — "Data adapters … are invoked by the platform/assembler
 *   and passed down as props." This is that adapter.
 * - `sdk/AGENTS.md:38-53` — the read API is **stream-first**:
 *   `EventReadContext.stream(filters)` "is the default read path", and "Use
 *   `stream` for anything list-based or live — … bids and auction activity".
 *   This module is written against `EventReadContext.stream`, not against a
 *   transport.
 * - `sdk/AGENTS.md:59-61` — `sdk/` stays rxjs-free; the platform adapter maps
 *   applesauce's RxJS to `AsyncIterable`. So the transport-touching half of the
 *   seam is here, never in `sdk/`.
 * - `AGENTS.md:85-87` — "All new Nostr relay I/O must route through the SDK seam
 *   `sdk/core/nostr-io` … via the web host `platform/web/sdkNostrIo.ts`".
 *   `createWebArenaAuctionRead` below is the only part that touches I/O, and it
 *   does so through exactly that host.
 *
 * (Measured note: `AGENTS.md` does **not** itself state a "read seam" or a
 * `ui/` ↔ `platform/` split rule; the rules quoted above are the ones that
 * actually exist and that decide this placement. See the run report.)
 *
 * ## Multi-relay, and the failure it is for
 *
 * Each relay gets its **own** subscription, not one pooled subscription. That is
 * deliberate: `notes/REPLY-nostr-verdict-contract.md` §2 names equivocation —
 * one relay showing different verdicts to different clients — as the real
 * weakness of a relay-fed read, and says the mitigation is "publish to ≥2 and
 * have the client diff them". One pooled subscription cannot diff; per-relay
 * subscriptions can, and they also isolate latency.
 *
 * What the caller sees in each degraded case:
 *
 * | condition                       | what happens                                                        | what the caller sees |
 * | ------------------------------- | ------------------------------------------------------------------- | -------------------- |
 * | no relay configured             | nothing is opened                                                   | `caught-up` at once; `health.noRelaysReachable === true`; `auctions: []` |
 * | every relay unreachable/errors  | each pump fails independently, nothing throws out of the read        | empty snapshot, `health.relays[*].status === 'unreachable'`/`'error'` |
 * | one relay down, others healthy  | the dead pump ends, the others keep delivering; no stall             | full data; `health.relays[dead].status === 'unreachable'`, `health.unreachable` names it |
 * | one relay slow — connected, silent | it is dropped at `deadlineMs`; the others already delivered | partial data at the deadline; that relay is `'timeout'`, in `health.pending` — it could still answer |
 * | one relay never connects        | its socket never opened, so it cannot answer; the read classifies it at its own deadline from the transport's connect truth | partial data; that relay is `'unreachable'`, named in `health.unreachable` — **not** pending, so a read whose only non-answerers are dead relays is `settled` |
 * | one relay refuses the filter    | it CLOSEs with a reason (or NOTICEs a refusal); no follow-up REQ is opened on it | `health.relays[refuser].status === 'refused'`; `health.refused` names it; **not** pending |
 * | one relay lying                 | its events go through the same gate as everyone's: wrong kind, bad JSON, missing anchor, a 1440 update that changes an immutable field | dropped and counted in `health.relays[relay].refusals` + `snapshot.refusals`; never in `auctions` |
 *
 * `health.answered` is the field that answers "did this relay deliver data?".
 * `health.pending` is the field that answers "is a relay still to be heard
 * from?" — and it names **only** the silent ones. A relay that refused the
 * subscription, or that could not be reached, is a settled fact about that relay
 * (`health.refused` / `health.unreachable`) and never holds the read open. Three
 * measured caveats, all pinned by tests rather than papered over:
 *
 * - the web transport does not always surface EOSE, so `health.eose` may be
 *   empty on a healthy read; a relay that delivered events is `answered`
 *   regardless;
 * - on a **bounded** read (`snapshot`) the transport's `fetchEvents` turns a
 *   connection failure into an empty array, so a silent relay is
 *   indistinguishable from an empty one. `events()` is the live read and keeps
 *   the distinction; reach for it when it matters;
 * - the refusal/unreachable classification is the **transport's** — a `CLOSED`
 *   naming a filter error, a refusal `NOTICE`, a connection that fails — and it
 *   arrives when the relay itself says so. The one classification the read makes
 *   is at its own deadline, from the transport's connect truth
 *   (`init.relayConnected`): a relay whose socket never opened cannot answer, so
 *   it is `unreachable`, not still-waiting. Nothing settles early either way —
 *   the read waits for the relay's own verdict for its whole deadline, there is
 *   no per-relay margin that ends it first, and at the deadline the whole read
 *   gives up waiting together and then finishes reading what its transports had
 *   already delivered (`pump`) before it ends (see the note at the web host,
 *   `createWebArenaAuctionRead`).
 *
 * `snapshot()` therefore **never rejects** because of the network; it resolves
 * with what arrived and a `health` that says what did not. It rejects only when
 * the caller's own `signal` aborts it… and in fact it does not even do that: an
 * aborted read resolves with the partial result and `health.aborted === true`.
 *
 * ## Ordering and dedupe
 *
 * - Dedupe: by event id. `id` is the event hash, so two relays can only agree
 *   on an id or deliver different ids; there is no merge to do, only a union.
 *   The `relays` array on each event records who delivered it.
 * - Order: `created_at` **descending**, ties broken by the **lexically lowest
 *   id**. Derived, not guessed, from the protocol code:
 *   `sdk/core/event-store/mergeRules.ts:24-28` ("NIP-01: newer `created_at`
 *   wins; ties go to the lexically lowest id") and
 *   `sdk/core/event-store/filter.ts:32-34` (`selectMatching` sorts
 *   `b.created_at - a.created_at || a.id.localeCompare(b.id)`). Bids inside an
 *   auction are ordered **ascending** — a bid chain reads forwards.
 *
 * ## 1440 is regular, so "latest version wins" is built here
 *
 * `1440` is a NIP-01 *regular* kind: the relay stores every version side by
 * side and replaces nothing (`notes/DECISION-auction-kinds-and-editable-allowlist.md`
 * §4, "What is NOT free in this range"). So:
 *
 * - the **root** is the earliest `1440` by `created_at` for `(seller, d)`
 *   (decision §4.1);
 * - a later version is an **update** only if its `e` tag names that root
 *   (decision §4.3) — an event that does not supersede the root is not an
 *   update and is ignored, never guessed at;
 * - an update is **accepted** only if every field in the immutable allow-list
 *   is unchanged from the root
 *   (decision §3, §4.3);
 * - the **canonical** version is the latest accepted one by `created_at`
 *   (decision §4, last bullet).
 *
 * A rejected update is not silently swallowed: it lands in
 * `snapshot.rejectedCreates` with the field that changed, per
 * `AGENTS.md:111-115` (a visitor "cannot tell a curated item from a broken one"
 * if a constraint failure is invisible).
 */

import type { EventFilter, EventStorePort, EventStreamItem, NostrEventLike } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { bulkLaneFor, createWebRelayReadContext, webRelayConnected } from '@platform/web/sdkNostrIo'
import {
	arenaAuctionFilters,
	arenaCreateAdmitFilter,
	arenaReopenFilters,
	decodeArenaEvent,
	emptyHealth,
	projectArenaEvents,
	summarizeHealth,
	unadmittedCreateIds,
	type ArenaAuctionEvent,
	type ArenaAuctionSnapshot,
	type ArenaReadHealth,
	type ArenaRefusedEvent,
	type ArenaRelayStatus,
} from '@sdk/commerce/auctions/arena'

// =========================================================================
// The multi-relay read
// =========================================================================

export interface ArenaRelayOpenOptions {
	/** Aborts this relay's subscription. */
	signal?: AbortSignal
	/** A bounded read: the source should end at its caught-up marker rather than stay open. */
	bounded?: boolean
	/**
	 * A small targeted follow-up (a few events by id), not the arena answer. The
	 * web transport sends it on our relay's small-reads socket (ADR-0043).
	 */
	targeted?: boolean
}

/**
 * Opens one relay's stream. The production shape is
 * `(filters, opts) => createWebRelayReadContext(store, [url]).stream(filters, opts)`,
 * so the transport stays the SDK's (`AGENTS.md:85-87`) and this module stays
 * pure enough to test with a fake that never touches a socket.
 */
export type ArenaRelayOpen = (
	filters: readonly EventFilter[],
	options: ArenaRelayOpenOptions,
) => AsyncIterable<EventStreamItem<NostrEventLike>>

export type ArenaRelayOpenFactory = (relayUrl: string) => ArenaRelayOpen

export interface ArenaAuctionReadInit {
	/** Every relay to read from. One subscription each; empty is legal and answers "nothing". */
	relays: readonly string[]
	openRelay: ArenaRelayOpenFactory
	/**
	 * The transport's own connection truth for one relay, asked **once, when the
	 * deadline fires**: `false` when the relay has no open socket, `null` when
	 * the transport cannot speak for it (no verdict — the relay keeps the old
	 * reading and stays `pending`).
	 *
	 * A relay that has said nothing and whose socket never opened cannot answer,
	 * so at the deadline it is `unreachable` — a settled "no" — and not
	 * `pending` ("we do not know yet"). This is the same truth the transport's
	 * own settle bound reads, asked here rather than waited for, because that
	 * bound is scheduled when its stream opens and so fires *after* this
	 * deadline: waiting for it left every never-connected relay `pending` and
	 * the lot page reported `incomplete` ("3 of 7 relays answered") on every
	 * cold load (measured 2026-11-20). Absent, every unanswered relay keeps the
	 * old `timeout` reading.
	 */
	relayConnected?: (url: string) => boolean | null
	/**
	 * The read's deadline, in ms — and, besides a caller abort, the only thing
	 * that ends a live read. Every relay connection stays open until then; a relay
	 * that has not answered by then is dropped and reported `'timeout'`, and the
	 * read returns everything that arrived. The production transport is given the
	 * same full bound, so there is no second, per-relay deadline. Defaults to
	 * 8000.
	 */
	deadlineMs?: number
	/**
	 * The subscription filters. Defaults to {@link arenaAuctionFilters} (the whole
	 * arena); a lot detail passes {@link arenaLotFilters} so the read resolves one
	 * lot instead of the firehose.
	 */
	filters?: readonly EventFilter[]
	/**
	 * Filters that only become knowable **after** an event has been read — a
	 * lot's create event id, which its bids' indexed `#e` tag needs. Called with
	 * every event the read has decoded so far; the first non-empty set is
	 * subscribed once per relay as a second REQ, and the read's caught-up waits
	 * for it. Absent → one subscription per relay, exactly as before.
	 */
	followUpFilters?: (events: readonly ArenaAuctionEvent[]) => readonly EventFilter[]
}

export type ArenaReadStreamItem =
	| { type: 'events'; events: ArenaAuctionEvent[] }
	| { type: 'refused'; refusals: ArenaRefusedEvent[] }
	| { type: 'caught-up'; health: ArenaReadHealth }

export interface ArenaAuctionRead {
	/**
	 * Live read: opens synchronously, delivers decoded events in batches as
	 * relays produce them (optimistic lazy-loading), emits **one** `caught-up`
	 * marker at its settled boundary — every subscribed REQ has reached its end:
	 * the relay's own EOSE, a refusal, or an unreachable classification, or, for
	 * a relay that connected but stayed silent, the deadline — and then ends at
	 * its deadline (or a caller abort). The marker is not the end: every relay
	 * connection stays open until the deadline, so a relay that has signalled
	 * EOSE is still read and a late event is still applied to the model. A page
	 * surface consumes one live read to the marker and stops; a caller that keeps
	 * consuming keeps receiving events until the read itself ends. A relay the
	 * transport gave up on but which then answers is counted as answered.
	 *
	 * The deadline ends the read's **wait**, not its **consumption**: what each
	 * transport has already delivered is read before the read ends (the drain,
	 * bounded by {@link ARENA_READ_DRAIN_QUIET_MS} and
	 * {@link ARENA_READ_DRAIN_CEILING_MS}), so the tail of an answer that landed at
	 * the deadline is applied rather than dropped.
	 */
	events(options?: { signal?: AbortSignal }): AsyncIterable<ArenaReadStreamItem>
	/**
	 * Bounded read: collect to `caught-up` (or the deadline, or an abort) and
	 * project. Resolves with partial data rather than rejecting when relays
	 * fail — see `health`.
	 */
	snapshot(options?: { signal?: AbortSignal }): Promise<ArenaAuctionSnapshot>
	/**
	 * The chain's **create-admissions** for the creates `events` names that carry
	 * none ({@link unadmittedCreateIds}) — one bounded REQ per relay, asked by the
	 * `#e` tag that addresses a create's own event id, and **only when something is
	 * missing**: a complete read opens no REQ and resolves empty.
	 *
	 * The returned events are **not** merged into any projection here: the caller
	 * projects them like any other batch, so "what an admission is" stays one rule
	 * in one place (`projectArenaEvents` → `arenaCreateAdmitRead.ts`). The caller
	 * also owns the budget (`deadlineMs`), because it is the caller that knows how
	 * long the page may wait for the read to be complete.
	 */
	missingCreateAdmissions(
		events: readonly ArenaAuctionEvent[],
		options?: {
			signal?: AbortSignal
			deadlineMs?: number
			/**
			 * Called with each relay's answer as that relay finishes, before the
			 * slowest one does. Closing soon shows our own relay's answer at once
			 * instead of waiting on the public relays (ADR-0043).
			 */
			onRelayAnswer?: (answer: { events: ArenaAuctionEvent[]; refusals: ArenaRefusedEvent[] }) => void
		},
	): Promise<{ events: ArenaAuctionEvent[]; refusals: ArenaRefusedEvent[] }>
	/** Abort every open subscription. */
	close(): void
}

/**
 * How long {@link ArenaAuctionRead.missingCreateAdmissions} may wait for its one
 * REQ per relay. It is a second, smaller budget after the read's own deadline:
 * the REQ is one indexed lookup per relay, and a page must not wait on a relay
 * that will not answer this one question.
 */
export const DEFAULT_MISSING_ADMISSION_DEADLINE_MS = 1500

const DEFAULT_DEADLINE_MS = 8000

/**
 * How long a read waits before it asks the transport's connect truth about a
 * relay that has said nothing, and classifies the ones with no socket
 * `unreachable` — the one-shot grace.
 *
 * A relay whose socket never opened cannot answer, so it is a settled fact
 * about the relay rather than a pending guess, and the read already rules that
 * way at its deadline (`init.relayConnected?.(url) === false`). Asking only at
 * the deadline meant a page surface — which consumes one live read to its
 * caught-up marker — could not settle before the read's full 8 s bound even
 * though every relay had already answered or plainly could not, and the marker
 * then waited on the transport's own (later) settle bound. The grace asks the
 * same question earlier; it does not change what the answer means, and a relay
 * that connected but stayed silent is untouched (it still holds to the
 * deadline and its `timeout`).
 *
 * 1500 ms is the same order as {@link DEFAULT_MISSING_ADMISSION_DEADLINE_MS}
 * (1500), which this codebase already treats as "long enough for one REQ on a
 * live link, short enough that a page must not wait past it", and it leaves
 * room for a slow TCP + TLS + WebSocket handshake on a bad mobile link
 * (measured cold-load handshakes run to ~1 s). It is under a fifth of the
 * default 8 s read deadline, so a page surface's marker is not held to the
 * transport's bound. A relay that opens its socket only after the grace and
 * then answers is still upgraded to `ok` by `answer()` — the give-up was the
 * guess, the answer is the fact.
 */
export const ARENA_READ_UNREACHABLE_GRACE_MS = 1500

/**
 * How long a pump keeps taking what the transport hands over before it gives up
 * on it — **the drain after the deadline**.
 *
 * The deadline ends the read's *wait*, not its *consumption*. A pump holds one
 * pull in flight; when the deadline fires that pull is often already carrying
 * the item the relay was mid-answer with (measured 2026-11-20: the arena REQ's
 * kind-1449 window is shared by three schemas the chain publishes in bursts, so
 * the create-admissions a list needs are the answer's tail, and a read that
 * breaks out of its pump at the deadline drops them). The drain reads what is
 * in hand and stops when the transport hands nothing over for this long.
 *
 * 100 ms is an order of magnitude above the measured cost of one item's step
 * (decode plus the store's admission of it: a handful of ms live), so a slow
 * step cannot be mistaken for a quiet transport; and it is 1.25% of the read's
 * own 8 s budget.
 */
export const ARENA_READ_DRAIN_QUIET_MS = 100

/**
 * The hard cap on the drain, armed once when the deadline fires and never
 * re-armed — which is why the drain cannot grow without limit. A pump stops
 * taking new items here even while a relay keeps delivering, so a read ends at
 * its deadline plus at most {@link ARENA_READ_DRAIN_QUIET_MS} (the drain of what
 * was in hand: the normal case) and never later than
 * `ARENA_READ_DRAIN_CEILING_MS + ARENA_READ_DRAIN_QUIET_MS`.
 */
export const ARENA_READ_DRAIN_CEILING_MS = 1000

/** The sentinel a drain step resolves with when the transport has nothing already handed over. */
const READ_DRAIN_IDLE = Symbol('arena.read.drain-idle')

/**
 * How far **before** the newest event a read already holds a **reopen** starts
 * asking ({@link arenaReopenFilters}).
 *
 * A live read is reopened every cycle (it ends at its own deadline), and
 * everything it already delivered is in its caller's accumulator: re-asking for
 * it spends each filter's budget — a relay caps every filter's answer — and the
 * read's own deadline re-reading events the page has, and a cycle cut at its
 * deadline drops the tail of the answer it had not consumed. So a reopen asks
 * from a little before the newest it holds instead of from the beginning.
 *
 * 300 s is not the delivery gap (a cycle is at most ~10 s): it is the window in
 * which the app still accepts an event published **before** the newest it holds
 * — a republish, a relay that indexed late, a publisher's skewed clock — so a
 * reopen re-asks for those a few times before it stops. It is over 30 cycles of
 * the read's own deadline, and well under the app's 900 s safety scale.
 */
export const ARENA_READ_REOPEN_SLACK_SEC = 300

/**
 * One drain step: the pull when the transport hands its item over within
 * `quietMs`, and {@link READ_DRAIN_IDLE} when it does not — nothing is in hand,
 * so the pump stops instead of waiting for the network.
 *
 * The `pull` is the same promise the pump has had in flight since before the
 * deadline: the item the deadline interrupted is this step's item, never a later
 * one. Its rejection still reaches the pump, which settles the relay `'error'`.
 */
function drainStep(
	pull: Promise<IteratorResult<EventStreamItem<NostrEventLike>>>,
	quietMs: number,
): Promise<IteratorResult<EventStreamItem<NostrEventLike>> | typeof READ_DRAIN_IDLE> {
	const { promise: quiet, resolve } = Promise.withResolvers<typeof READ_DRAIN_IDLE>()
	const timer = setTimeout(() => resolve(READ_DRAIN_IDLE), quietMs)
	return Promise.race([pull, quiet]).finally(() => clearTimeout(timer))
}

interface QueueEvent {
	kind: 'event'
	relay: string
	event: ArenaAuctionEvent
}
interface QueueRefusal {
	kind: 'refusal'
	relay: string
	refusal: ArenaRefusedEvent
}
interface QueueSettled {
	kind: 'settled'
	relay: string
}
interface QueueWake {
	kind: 'wake'
}
type QueueItem = QueueEvent | QueueRefusal | QueueSettled | QueueWake

/** The per-relay mutable health the pumps write into. */
interface MutableHealth {
	url: string
	status: ArenaRelayStatus
	events: number
	refusals: number
	eose: boolean
	error: string | null
	/** The read boundary was reached for this relay (once per relay, for health). */
	settled: boolean
	/** The transport gave up on this relay (its never-EOSE fallback), which is not an answer. */
	givenUp: boolean
}

export function createArenaAuctionRead(init: ArenaAuctionReadInit): ArenaAuctionRead {
	const relays = [...init.relays]
	const deadlineMs = init.deadlineMs ?? DEFAULT_DEADLINE_MS
	const controllers = new Set<AbortController>()
	/**
	 * The newest `created_at` this **read instance** has delivered, across cycles —
	 * what a reopen has already given its caller ({@link ARENA_READ_REOPEN_SLACK_SEC}).
	 * Per instance, not per cycle: the caller's accumulator survives the reopen,
	 * and so must this.
	 */
	let newestDeliveredAt: number | null = null

	function run(options: { signal?: AbortSignal; bounded?: boolean }): AsyncIterable<ArenaReadStreamItem> {
		const bounded = options.bounded === true

		return {
			async *[Symbol.asyncIterator]() {
				const controller = new AbortController()
				controllers.add(controller)
				const onCallerAbort = () => {
					controller.abort()
					push({ kind: 'wake' })
				}
				if (options.signal?.aborted) controller.abort()
				else options.signal?.addEventListener('abort', onCallerAbort)

				const queue: QueueItem[] = []
				let wake: (() => void) | null = null
				let allDone = relays.length === 0
				let caughtUpEmitted = false
				let aborted = controller.signal.aborted
				// The one thing that ends a live read: its deadline (or a caller abort) —
				// and after the deadline only the drain of what the transport had already
				// handed over (see `pump`). A settled subscription is *not* an end — see
				// the settle marker below.
				let deadlineFired = false
				// A gate that opens (resolving `READ_DRAIN_IDLE`) when the deadline fires,
				// so a pump's wait for the transport never outlives the read's own
				// deadline: the pull it was waiting on is then drained rather than dropped
				// with the tail.
				const deadlineGate = Promise.withResolvers<typeof READ_DRAIN_IDLE>()
				/** The drain's cap reached: relays that will not stop delivering stop being read. */
				let drainCeilingReached = false
				let drainCeilingTimer: ReturnType<typeof setTimeout> | undefined
				/** The read's own end bound, one quiet window past the cap, whatever the pumps do. */
				let drainEnded = false
				let drainEndTimer: ReturnType<typeof setTimeout> | undefined

				function push(item: QueueItem): void {
					queue.push(item)
					wake?.()
					wake = null
				}

				function wait(): Promise<void> {
					return new Promise<void>((resolve) => {
						wake = resolve
					})
				}

				const mutable = new Map<string, MutableHealth>()
				for (const url of relays) {
					mutable.set(url, { url, status: 'ok', events: 0, refusals: 0, eose: false, error: null, settled: false, givenUp: false })
				}
				let doneCount = 0
				// Subscriptions, not relays: a follow-up filter opens a second REQ on
				// the same relay, and the caught-up marker must wait for every REQ that
				// was opened — otherwise a bounded read closes before the follow-up's
				// bids arrive. Without `followUpFilters` the two counts are identical.
				let openSubscriptions = 0
				let settledSubscriptions = 0
				const subscriptions = new Set<{ url: string; settled: boolean }>()
				/** Filter sets already subscribed: the base set, plus every follow-up. */
				const openedFilters = new Set<string>()
				const seenEvents: ArenaAuctionEvent[] = []
				const seenIds = new Set<string>()

				function healthSnapshot(): ArenaReadHealth {
					aborted = controller.signal.aborted
					return summarizeHealth([...mutable.values()], aborted)
				}

				/**
				 * One settle per relay: the read boundary is reached once for health, so a
				 * relay's own teardown cannot upgrade a `timeout` it never earned. The
				 * caught-up marker counts *subscriptions* instead (see below).
				 */
				function settle(url: string, status: ArenaRelayStatus, error: string | null = null): void {
					const entry = mutable.get(url)
					if (entry === undefined || entry.settled) return
					entry.settled = true
					entry.status = status
					entry.error = error
					push({ kind: 'settled', relay: url })
				}

				/**
				 * A relay that **answered**: settle it `'ok'`, or upgrade a relay already
				 * given up on (`'timeout'`, `'refused'`, `'unreachable'`) when it answers
				 * late — the answer is a fact, the give-up was a guess. Only an event or
				 * an EOSE reaches here; a stream merely ending does not, so a relay
				 * dropped at the deadline cannot be upgraded by its own teardown.
				 */
				function answer(url: string): void {
					const entry = mutable.get(url)
					if (entry === undefined) return
					if (!entry.settled) {
						settle(url, 'ok')
						return
					}
					if (entry.status === 'ok') return
					entry.status = 'ok'
					entry.error = null
					push({ kind: 'settled', relay: url })
				}

				/**
				 * A relay the **transport classified**: it refused the subscription, or it
				 * could not be reached. That is a fact about the relay, so it settles an
				 * unsettled one and it upgrades the estimate the deadline already recorded
				 * (`'timeout'`/`'closed'`) — the give-up was a guess, the classification is a
				 * fact. `answer()` is this same rule for "yes".
				 */
				function classify(url: string, status: 'refused' | 'unreachable', error: string | null = null): void {
					const entry = mutable.get(url)
					if (entry === undefined) return
					if (entry.settled && entry.status !== 'timeout' && entry.status !== 'closed') return
					entry.settled = true
					entry.status = status
					entry.error = error
					push({ kind: 'settled', relay: url })
				}

				/**
				 * Mark one subscription's boundary reached; the caught-up gate counts these.
				 * The last one to settle is a fact the read loop must see even when the
				 * transport has queued nothing: a live read whose final REQ settles while
				 * the queue is empty would otherwise sleep until the deadline to notice it,
				 * and emit its caught-up marker there instead of at the boundary.
				 */
				function markSubscriptionSettled(subscription: { url: string; settled: boolean }): void {
					if (subscription.settled) return
					subscription.settled = true
					settledSubscriptions += 1
					if (settledSubscriptions >= openSubscriptions) push({ kind: 'wake' })
				}

				/**
				 * Every subscription opened on one relay that has not settled yet — the
				 * grace below settles them together with the relay, so the caught-up gate
				 * is not held open by a REQ whose relay plainly cannot answer it.
				 */
				function settleRelaySubscriptions(url: string): void {
					for (const subscription of subscriptions) if (subscription.url === url) markSubscriptionSettled(subscription)
				}

				/**
				 * A relay's accounting when the read **stops waiting** on it: `'ok'` when it
				 * delivered anything on any REQ, `'timeout'` when it has said nothing at all.
				 */
				function stopWaiting(entry: MutableHealth): void {
					if (entry.settled) return
					settle(entry.url, entry.eose || entry.events > 0 ? 'ok' : 'timeout')
				}

				/**
				 * A second REQ for a filter set that only became knowable after an
				 * event was read (`init.followUpFilters`). One subscription per distinct
				 * set per relay; the base set is already open and never repeated. Called
				 * before the event is pushed, so the caught-up gate counts the new REQ
				 * before the main loop may drain the batch.
				 */
				function openFollowUps(event: ArenaAuctionEvent): void {
					const followUp = init.followUpFilters
					if (followUp === undefined) return
					// The deadline is the read's contract: a REQ opened after it would be
					// cut with the drain, and the read opens none — what it already asked
					// for is what the drain finishes.
					if (deadlineFired || controller.signal.aborted) return
					if (seenIds.has(event.id)) return
					seenIds.add(event.id)
					seenEvents.push(event)
					const filters = followUp(seenEvents)
					if (filters.length === 0) return
					const key = JSON.stringify(filters)
					if (openedFilters.has(key)) return
					openedFilters.add(key)
					for (const url of relays) {
						// A relay that refused the base subscription (or that could not be
						// reached) cannot serve a follow-up REQ either: opening one asks a
						// closed door, and the refusal is already a settled fact.
						const entry = mutable.get(url)
						if (entry !== undefined && (entry.status === 'refused' || entry.status === 'unreachable' || entry.status === 'error')) continue
						pump(url, arenaReopenFilters(filters, reopenedSince))
					}
					// A follow-up opened after the base pumps ended: the read is not done.
					allDone = false
				}

				function pump(url: string, filters: readonly EventFilter[]): void {
					const entry = mutable.get(url)
					const subscription = { url, settled: false }
					subscriptions.add(subscription)
					openSubscriptions += 1
					void (async () => {
						try {
							const iterator = init.openRelay(url)(filters, { signal: controller.signal, bounded })[Symbol.asyncIterator]()
							// One pull in flight at a time, and never abandoned while a step
							// can still use it: the pull the deadline interrupts is the item
							// the transport was already handing over, and the drain below
							// reads that same promise rather than a later one.
							let inFlight: Promise<IteratorResult<EventStreamItem<NostrEventLike>>> | null = null
							const pulled = (): Promise<IteratorResult<EventStreamItem<NostrEventLike>>> => (inFlight ??= iterator.next())
							while (true) {
								// A caller abort ends the pump at once: the read is being torn
								// down, and its partial result is what the caller asked for.
								if (controller.signal.aborted) break
								let step: IteratorResult<EventStreamItem<NostrEventLike>> | typeof READ_DRAIN_IDLE
								if (!deadlineFired) {
									// Wait for the transport, but never past the read's deadline.
									step = await Promise.race([pulled(), deadlineGate.promise])
									// The deadline fired: the pull stays in flight and the drain
									// takes it over on the next turn.
									if (step === READ_DRAIN_IDLE) continue
								} else {
									// The drain: what the transport has already delivered, taken
									// until it hands over nothing for `ARENA_READ_DRAIN_QUIET_MS`
									// (or the cap says the relay will not stop delivering). The
									// deadline ended the read's *wait*, not its *consumption*.
									if (drainCeilingReached) break
									step = await drainStep(pulled(), ARENA_READ_DRAIN_QUIET_MS)
									// Nothing in hand within the quiet window: this pump's drain is
									// over. The pull it leaves in flight belongs to the transport,
									// which the read tears down as it ends; an item that lands only
									// after this is past the drain's bound, not one the read held.
									if (step === READ_DRAIN_IDLE) break
								}
								inFlight = null
								if (step.done === true) break
								const item = step.value
								if (item.type === 'caught-up') {
									// "Settled" is what this marker means: for a one-relay
									// context it fires when that relay reached EOSE *or* when the
									// transport's own never-EOSE timer gave up. EOSE is reported
									// literally; `answered` is what a caller should trust, because
									// a relay that delivered events plainly answered even if its
									// transport never surfaces EOSE (measured on ws://, 2026-11-13).
									const eoseReported = item.info.eose.length > 0
									if (entry !== undefined) entry.eose = eoseReported
									// A bounded read that returns without throwing counts as answered:
									// the transport's bounded path swallows a connection failure into
									// an empty answer (measured on a dead port, 2026-11-13), so a
									// bounded read cannot tell "empty" from "unreachable". A live read can.
									if (bounded) {
										settle(url, 'ok')
										markSubscriptionSettled(subscription)
										return
									}
									// Live read: a relay that has actually spoken is settled here.
									// A relay that refused the subscription, or that could not be
									// reached, has also answered — with "no" — and is a settled fact
									// about it, so it must not hold the read open
									// (`sdk/core/event-store/read.ts`, `CaughtUpInfo.refused` /
									// `.unreachable`). A relay the transport merely gave up on but
									// which is still connected and silent is *not* settled: it could
									// still answer. Measured 2026-11-19 on the live page: the app
									// relay's first kind-1440 EVENT arrived at 8759 ms, after the
									// transport's 8 s fallback; recording that relay `timeout` closed
									// the read and the notice said no relay answered for a lot that
									// exists.
									if (eoseReported || (entry?.events ?? 0) > 0) {
										answer(url)
										// The relay answered this REQ; its boundary is reached even
										// though the live stream keeps delivering.
										markSubscriptionSettled(subscription)
									} else {
										const refusal = item.info.refused?.find((fact) => fact.relay === url)
										if (refusal !== undefined) {
											classify(url, 'refused', refusal.reason)
											markSubscriptionSettled(subscription)
										} else if (item.info.unreachable?.includes(url) === true) {
											classify(url, 'unreachable')
											markSubscriptionSettled(subscription)
										} else if (entry !== undefined) entry.givenUp = true
									}
									continue
								}
								const decoded = decodeArenaEvent(item.event, url)
								if (entry !== undefined) {
									if (decoded.ok) entry.events += 1
									else entry.refusals += 1
								}
								if (decoded.ok) {
									// What the next cycle's reopen starts from (see `reopenedSince`).
									if (newestDeliveredAt === null || decoded.event.createdAt > newestDeliveredAt) {
										newestDeliveredAt = decoded.event.createdAt
									}
									openFollowUps(decoded.event)
									push({ kind: 'event', relay: url, event: decoded.event })
									// A relay the transport had given up on that then delivers has
									// answered: the late event is the answer.
									if (entry?.givenUp === true) answer(url)
								} else push({ kind: 'refusal', relay: url, refusal: decoded.refusal })
							}
							if (bounded && entry !== undefined) entry.eose = true
							const answeredOnEnd = bounded || entry?.eose === true || (entry?.events ?? 0) > 0
							// The stream ended without an EOSE and without an event. That is
							// **not** an answer: a transport that failed to connect records
							// `unreachable` for the relay itself before its stream ends, so an
							// unclassified end here stays `'closed'` (silence) and the deadline
							// decides — never an upgrade to "answered".
							settle(url, answeredOnEnd ? 'ok' : 'closed')
							markSubscriptionSettled(subscription)
						} catch (error) {
							settle(url, 'error', error instanceof Error ? error.message : String(error))
							markSubscriptionSettled(subscription)
						} finally {
							markSubscriptionSettled(subscription)
							doneCount += 1
							allDone = doneCount >= openSubscriptions
							push({ kind: 'wake' })
						}
					})()
				}

				// Empty relay list: answer immediately and honestly.
				if (relays.length === 0) {
					caughtUpEmitted = true
					yield { type: 'caught-up', health: healthSnapshot() }
					controllers.delete(controller)
					options.signal?.removeEventListener('abort', onCallerAbort)
					return
				}

				// The deadline ends the read's **wait**: the relays stopped answering are
				// settled below, and the pumps stop waiting on the transport. What the
				// transport has *already* delivered is still read — the drain in `pump` —
				// and only then does the read end, so a relay whose answer is in hand at
				// the deadline is not cut off with the tail. Until the deadline the relay
				// connections stay open for the full `deadlineMs`, which is why a relay
				// that signalled EOSE and then stayed quiet is still read.
				const deadline = setTimeout(() => {
					// The deadline is where the read **knows**: it stops waiting on every
					// relay that has not answered, and it settles each one synchronously
					// from the transport's own connection truth — no second per-relay
					// timer, because the transport's bound is scheduled later than this
					// one and would land after the read had already reported.
					for (const entry of mutable.values()) {
						// A relay that delivered events (or an EOSE) answered, even when its
						// transport never surfaced the EOSE — settling it `timeout` is what
						// made a read that received events report `no-relays`.
						if (entry.events > 0 || entry.eose) {
							stopWaiting(entry)
							continue
						}
						// It said nothing. If its socket never opened it cannot answer, so it
						// is `unreachable` — a settled fact about the relay, the same one the
						// transport's settle bound would record — and not `pending`, which
						// means "we do not know yet"; at the deadline we do. `null` is the
						// transport declining to speak: the relay keeps the silence reading.
						if (init.relayConnected?.(entry.url) === false) classify(entry.url, 'unreachable')
						else stopWaiting(entry)
					}
					// A follow-up REQ that never answered must not hold the read open past
					// its deadline either; its subscription is dropped with the read.
					for (const subscription of subscriptions) markSubscriptionSettled(subscription)
					deadlineFired = true
					// The drain, and its cap. The gate releases every pump's wait: the pump
					// keeps the pull in flight and reads what it holds, instead of breaking
					// out of the loop with the item already in hand. A pump stops on its own
					// once the transport hands over nothing for one quiet window; a relay
					// that never goes quiet stops being read at the cap, and `drainEndTimer`
					// bounds the read itself whatever the pumps do.
					deadlineGate.resolve(READ_DRAIN_IDLE)
					drainCeilingTimer = setTimeout(() => {
						drainCeilingReached = true
					}, ARENA_READ_DRAIN_CEILING_MS)
					drainEndTimer = setTimeout(() => {
						drainEnded = true
						push({ kind: 'wake' })
					}, ARENA_READ_DRAIN_CEILING_MS + ARENA_READ_DRAIN_QUIET_MS)
					push({ kind: 'wake' })
				}, deadlineMs)

				// The one-shot grace: ask the transport's connect truth about every relay
				// that has still said nothing, and settle the ones with no socket
				// `unreachable` — a settled fact about the relay, the same rule the
				// deadline applies, asked early so a never-connected relay does not hold
				// the caught-up marker to the transport's bound. `null` is never a
				// verdict: a relay the transport cannot speak for keeps the silence
				// reading, and a relay that connected but stayed silent is untouched (it
				// still holds to the deadline). The classification is not an end: the
				// relay's subscription stays open and a late answer still upgrades it to
				// `ok` (`answer()`), so the marker's health is a snapshot, not a verdict
				// the read refuses to revise.
				const grace = setTimeout(() => {
					if (deadlineFired || controller.signal.aborted) return
					for (const entry of mutable.values()) {
						if (entry.settled) continue
						if (init.relayConnected?.(entry.url) !== false) continue
						classify(entry.url, 'unreachable')
						settleRelaySubscriptions(entry.url)
					}
				}, ARENA_READ_UNREACHABLE_GRACE_MS)

				/**
				 * The filters **this cycle** asks a relay for. The first cycle asks for the
				 * set it was given; every later one is a **reopen** of that same read, and
				 * asks from a little before the newest event it already holds
				 * ({@link ARENA_READ_REOPEN_SLACK_SEC}) instead of re-asking for the whole
				 * answer the caller's accumulator already has. One window for the whole
				 * cycle, so every REQ it opens — the follow-ups included — asks the same
				 * question. A bounded read is never narrowed: it is one answer, and the
				 * caller of a `snapshot()` wants the set it asked for.
				 */
				const heldCeiling = newestDeliveredAt === null ? null : Math.min(newestDeliveredAt, Math.floor(Date.now() / 1000))
				const reopenedSince = bounded || heldCeiling === null ? null : Math.max(0, heldCeiling - ARENA_READ_REOPEN_SLACK_SEC)

				const baseFilters = init.filters ?? arenaAuctionFilters()
				openedFilters.add(JSON.stringify(baseFilters))
				for (const url of relays) pump(url, arenaReopenFilters(baseFilters, reopenedSince))

				try {
					while (true) {
						aborted = controller.signal.aborted
						if (controller.signal.aborted && !caughtUpEmitted) {
							for (const entry of mutable.values()) if (!entry.settled) settle(entry.url, 'closed')
							for (const subscription of subscriptions) markSubscriptionSettled(subscription)
						}
						if (queue.length === 0) {
							// `allDone` is every pump having ended on its own, and it is the
							// live read's exit: the deadline ends each pump's *wait*, the
							// drain then ends each pump with what its transport had already
							// delivered (`pump`), and only then does the read end. So no
							// subscription ending can shorten a live read, and the deadline
							// alone no longer ends one. `drainEnded` is the read's own bound —
							// one quiet window past the drain's cap — and it ends the read
							// even if a pump never does.
							if (allDone || drainEnded) break
							await wait()
							continue
						}

						const batch = queue.splice(0, queue.length)
						const events: ArenaAuctionEvent[] = []
						const refusals: ArenaRefusedEvent[] = []

						for (const item of batch) {
							if (item.kind === 'event') events.push(item.event)
							else if (item.kind === 'refusal') refusals.push(item.refusal)
						}

						if (events.length > 0) yield { type: 'events', events }
						if (refusals.length > 0) yield { type: 'refused', refusals }

						// The **boundary** — every subscribed REQ has reached its end: the
						// relay's own EOSE, a refusal, an unreachable classification, or the
						// deadline's own mark for a relay that connected and stayed silent —
						// is a settled fact, and the live read emits its one `caught-up`
						// marker **there**, whether the relays reached it themselves or the
						// deadline completed it.
						//
						// The marker is the boundary, not the read's end. A bounded read ends
						// at it only when the relays reached it before the deadline: after the
						// deadline its drain of what the transports already delivered must
						// still run, so it ends with its pumps and emits its marker from the
						// end-of-read path below. A live read does not end at the marker
						// either — every connection stays open to the deadline, the drain
						// included — but a page surface consumes one live read to the marker
						// and stops, so the marker must not wait for the drain.
						//
						// Measured on the deployed build, 2026-11-24: the reachable relays
						// EOSE the arena REQ in ~1.2 s (relay.playday.it 1143 ms, minibits
						// 1239 ms, primal 1474 ms), but a relay that connected and stayed
						// silent holds its subscription, so the **deadline** completes the
						// boundary; gating the live marker on `!deadlineFired` meant the
						// browse /auctions list stayed on its loading copy ~12.1 s (deadline
						// + drain + the caller's own admission REQ) instead of settling at the
						// deadline. The health carried is as of this moment, and a caller that
						// keeps consuming keeps receiving events — drained tail included —
						// until the read itself ends.
						if (settledSubscriptions >= openSubscriptions) {
							if (bounded) {
								if (!deadlineFired) break
							} else if (!caughtUpEmitted) {
								caughtUpEmitted = true
								yield { type: 'caught-up', health: healthSnapshot() }
							}
						}
					}

					if (!caughtUpEmitted) {
						caughtUpEmitted = true
						yield { type: 'caught-up', health: healthSnapshot() }
					}
				} finally {
					clearTimeout(deadline)
					clearTimeout(grace)
					clearTimeout(drainCeilingTimer)
					clearTimeout(drainEndTimer)
					controller.abort()
					controllers.delete(controller)
					options.signal?.removeEventListener('abort', onCallerAbort)
					allDone = true
				}
			},
		}
	}

	return {
		events(options) {
			return run({ signal: options?.signal, bounded: false })
		},

		async snapshot(options) {
			const byId = new Map<string, ArenaAuctionEvent>()
			const refusals: ArenaRefusedEvent[] = []
			let health = emptyHealth(relays)
			for await (const item of run({ signal: options?.signal, bounded: true })) {
				if (item.type === 'events') {
					for (const event of item.events) {
						const prior = byId.get(event.id)
						if (prior === undefined) byId.set(event.id, event)
						else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
					}
				} else if (item.type === 'refused') {
					refusals.push(...item.refusals)
				} else {
					health = item.health
					break
				}
			}
			return projectArenaEvents([...byId.values()], health, refusals)
		},

		async missingCreateAdmissions(events, options) {
			const ids = unadmittedCreateIds(events)
			if (ids.length === 0) return { events: [], refusals: [] }

			const controller = new AbortController()
			controllers.add(controller)
			const onCallerAbort = () => controller.abort()
			if (options?.signal?.aborted) controller.abort()
			else options?.signal?.addEventListener('abort', onCallerAbort)
			const timer = setTimeout(() => controller.abort(), options?.deadlineMs ?? DEFAULT_MISSING_ADMISSION_DEADLINE_MS)

			const collected: ArenaAuctionEvent[] = []
			const refusals: ArenaRefusedEvent[] = []
			const filters: EventFilter[] = [arenaCreateAdmitFilter(ids)]
			try {
				await Promise.all(
					relays.map(async (url) => {
						const answer: { events: ArenaAuctionEvent[]; refusals: ArenaRefusedEvent[] } = { events: [], refusals: [] }
						try {
							for await (const item of init.openRelay(url)(filters, { signal: controller.signal, bounded: true, targeted: true })) {
								// The web relay stream stays open after its caught-up marker (a
								// live read). This REQ is one question: the relay has answered.
								if (item.type === 'caught-up') break
								if (item.type !== 'event') continue
								const decoded = decodeArenaEvent(item.event, url)
								if (decoded.ok) answer.events.push(decoded.event)
								else answer.refusals.push(decoded.refusal)
							}
						} catch {
							// A relay that will not answer this one REQ adds nothing to the
							// answer; the read states what it has instead of failing the
							// whole question because one relay stayed quiet.
						}
						collected.push(...answer.events)
						refusals.push(...answer.refusals)
						if (answer.events.length > 0 || answer.refusals.length > 0) {
							try {
								options?.onRelayAnswer?.(answer)
							} catch {
								// The caller's callback does not change what this read answers.
							}
						}
					}),
				)
			} finally {
				clearTimeout(timer)
				controllers.delete(controller)
				options?.signal?.removeEventListener('abort', onCallerAbort)
			}
			return { events: collected, refusals }
		},

		close() {
			for (const controller of controllers) controller.abort()
			controllers.clear()
		},
	}
}

// =========================================================================
// The web host's wiring — the only part that touches a transport
// =========================================================================

export interface WebArenaAuctionReadInit {
	/** Every relay to read from; typically `webRelayPolicy('query')`. */
	relays: readonly string[]
	/** The shared event store. Admission stays the store's job (`sdk/AGENTS.md:42-45`). */
	store: EventStorePort<Event>
	deadlineMs?: number
	/** The subscription filters. Defaults to the whole arena ({@link arenaAuctionFilters}). */
	filters?: readonly EventFilter[]
	/** Filters that only become knowable after an event is read ({@link arenaLotFollowUpFilters}). */
	followUpFilters?: (events: readonly ArenaAuctionEvent[]) => readonly EventFilter[]
	/**
	 * Read our own relay over the app's **shared** socket instead of its own
	 * `bulk` one (ADR-0068). For a named lot, whose answer is a few events: the
	 * browser opens WebSockets to one host one at a time, so a third socket to
	 * our relay waited behind the other two handshakes and put the lot's REQ
	 * about 0.35 s after the shared socket was already open (measured
	 * 2026-11-30). The whole-arena index keeps `bulk` (ADR-0036).
	 */
	sharedSocket?: boolean
}

// There is deliberately **no** per-relay transport margin. The transport's
// never-EOSE fallback is given the read's own full `deadlineMs`, so a relay's
// connection is held open for exactly as long as the read is. A shorter,
// per-relay bound was a second deadline: it let one relay's settle end a read
// whose other relays could still deliver.
//
// That fallback is also later than the read's deadline — it is armed when a
// stream opens, the deadline when the read starts — so the read does not wait
// for the transport's verdicts: at its own deadline it asks the transport's
// connect truth (`webRelayConnected`) and classifies what is left itself.

/**
 * The production read: one `EventReadContext` **per relay** over the SDK seam
 * (`platform/web/sdkNostrIo.ts` → `sdk/core/nostr-io`), which is what makes the
 * per-relay diff possible. This is the only import of a transport in this
 * module, and it is deliberately at the edge rather than inside the reducer.
 */
/**
 * Longest a public relay waits for our relay's first answer before it is read
 * anyway (ADR-0038).
 */
export const PUBLIC_RELAY_HOLD_MS = 3000

/**
 * Hold public relays until our relay has caught up (ADR-0038). On a phone link
 * the public relays' copies of the arena (~400 KB, mostly not ours) shared the
 * bandwidth with our relay's answer, which is what the home page shows first.
 * Our relay goes first; the rest start when it catches up, or after
 * {@link PUBLIC_RELAY_HOLD_MS}, whichever is sooner. Same relays, same filters,
 * same deadline: only the start order changes.
 */
export function ownRelayFirst(
	relays: readonly string[],
	isOwn: (url: string) => boolean = (url) => bulkLaneFor(url) === 'bulk',
	holdMs: number = PUBLIC_RELAY_HOLD_MS,
) {
	if (!relays.some(isOwn) || relays.every(isOwn)) return null
	let open!: () => void
	const opened = new Promise<void>((resolve) => (open = resolve))
	const timer = setTimeout(() => open(), holdMs)
	void opened.then(() => clearTimeout(timer))
	return { isOwn, open, opened }
}

export function createWebArenaAuctionRead(init: WebArenaAuctionReadInit): ArenaAuctionRead {
	const deadlineMs = init.deadlineMs ?? DEFAULT_DEADLINE_MS
	const order = ownRelayFirst(init.relays)
	const laneFor = (url: string) => (init.sharedSocket ? 'shared' : bulkLaneFor(url))
	return createArenaAuctionRead({
		relays: init.relays,
		deadlineMs,
		filters: init.filters,
		followUpFilters: init.followUpFilters,
		openRelay: (url) => {
			const context = createWebRelayReadContext(init.store, [url], {
				// One bound for the whole read, and the read's deadline is the earlier
				// of the two: the transport's never-EOSE fallback is armed when this
				// stream opens (inside the pump), the read's deadline when the read
				// starts. So a relay that has said nothing is read for exactly as long
				// as the read lives, and the read — not the transport's timer — is what
				// gives up on it.
				deadlineMs,
				// Our relay's answer is the big one; its own socket keeps small
				// first-screen reads from queueing behind it (ADR-0036).
				lane: laneFor(url),
			})
			// A targeted read on our relay (the create-admissions, ADR-0043) rides the
			// small-reads socket. On the bulk socket its few KB queue behind the arena
			// answer still being written, and arrive seconds late.
			const lane = laneFor(url)
			let small: typeof context | null = null
			const forOptions = (options?: ArenaRelayOpenOptions) =>
				options?.targeted && lane === 'bulk'
					? (small ??= createWebRelayReadContext(init.store, [url], { deadlineMs, lane: 'shared' }))
					: context
			if (!order) return (filters, options) => forOptions(options).stream(filters, options)
			if (order.isOwn(url)) {
				return async function* (filters, options) {
					// Only the main read opens the gate for public relays: a targeted read
					// catching up says nothing about the arena answer.
					if (options?.targeted) {
						yield* forOptions(options).stream(filters, options)
						return
					}
					try {
						for await (const item of context.stream(filters, options)) {
							yield item
							if (item.type === 'caught-up') order.open()
						}
					} finally {
						order.open()
					}
				}
			}
			return async function* (filters, options) {
				const signal = options?.signal
				if (signal?.aborted) return
				await new Promise<void>((resolve) => {
					void order.opened.then(resolve)
					signal?.addEventListener('abort', () => resolve(), { once: true })
				})
				if (signal?.aborted) return
				yield* forOptions(options).stream(filters, options)
			}
		},
		// The connect truth the read asks at its own deadline: a relay whose socket
		// never opened cannot answer, so it is `unreachable` and not `pending`. The
		// transport's own bound fires after this deadline, so its verdict arrived too
		// late: frozen as `pending`, the never-connected relays left the lot page
		// `incomplete` ("3 of 7 relays answered") on every cold load (measured
		// 2026-11-20). Nothing settles early: this is a classification, not an end.
		relayConnected: (url) => webRelayConnected(url, laneFor(url)),
	})
}
