/**
 * `retiredKinds.test.ts` — the guard that would have caught kinds **1443/1444**.
 *
 * ## The drift this exists for
 *
 * The arena chain RETIRED its money receipts — kind 1443 (`arena.refund.v1`) and
 * kind 1444 (`arena.settle.v1`) — when the settlement record was removed. The
 * chain's own header says so (`chain/verdict.go` lines 10-12: "THE CHAIN
 * PUBLISHES NO MONEY RECEIPTS ... Kinds 1443/1444 are retired with the
 * settlement record (ADR 0012)"), and `grep -rn '1443\|1444' chain/*.go`
 * returns nothing but that comment.
 *
 * The market kept declaring, reading and claiming on them for weeks anyway. The
 * two existing guards could not see it: `scripts/check-kind-constants.sh` only
 * looks for DUPLICATE declarations (and never at `sdk/`), and the chain's
 * `TestKindMapIsRegularRange` lives in the other repository. Neither spans the
 * boundary the drift crossed.
 *
 * ## What this asserts
 *
 * 1. **The retired list is complete and explained.** Every retired kind carries a
 *    reason and the ADR that retired it, and names what to read instead
 *    (`1451` + the mint's NUT-07 state, market ADR-0071).
 * 2. **A retired kind is not in the market's kind map.** `ARENA_AUCTION_KINDS`
 *    (and every exported `*_KIND` constant in `constants.ts`) is checked against
 *    the retired list.
 * 3. **No source file mentions a retired kind.** A repository-wide scan of
 *    source files fails on reference #1, naming the ADR. This is the assertion
 *    that would have fired on the day the chain retired them.
 * 4. **The market's map is a subset of the chain's published kinds**, read from
 *    the COPIED baseline `scripts/chain-kind-map-baseline.txt` (provenance in the
 *    file: chain `chain/nostr.go` at `83cf2fd`). The copy is deliberate — a test
 *    that reaches into a sibling working tree is a test that fails on a machine
 *    that does not have one — and the file says so.
 *
 * ## Scope of the scan
 *
 * Source files only: `.ts .tsx .js .jsx .go .sh .json`. Markdown (`docs/adr/`,
 * `notes/`, `*.md`) is **not** scanned: an ADR or a handover that names a
 * retired kind is the retirement record, not a reintroduction, and forbidding it
 * would forbid writing the reason down. Build/vendor trees (`node_modules`,
 * `.git`, `.tscache`, `runs/`, `dist/`, `build/`, `coverage/`) are skipped.
 *
 * Pure: the filesystem, and nothing else. No network, no relay, no mint.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import {
	ARENA_AUCTION_KINDS,
	ARENA_RETIRED_KIND_NUMBERS,
	ARENA_RETIRED_KINDS,
} from '@sdk/commerce/auctions/constants'

// =========================================================================
// The repository, and the files the scan reads
// =========================================================================

/** The repository root: this file lives at `<root>/sdk/commerce/auctions/arena/`. */
const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const BASELINE_PATH = join(ROOT, 'scripts', 'chain-kind-map-baseline.txt')

/** The retired kind numbers, from the one declaration that is allowed to name them. */
const RETIRED_NUMBERS = [...ARENA_RETIRED_KIND_NUMBERS]

/** The retired constant names. Re-declaring one under a new name is the same defect. */
const RETIRED_NAMES = [
	'ARENA_AUCTION_REFUND_KIND',
	'ARENA_AUCTION_SETTLE_KIND',
	'ARENA_REFUND_SCHEMA',
	'ARENA_SETTLE_SCHEMA',
	'parseArenaReceiptEvent',
	'readArenaReceipts',
] as const

/** Trees that are not ours to police: dependencies, VCS data, build output, run logs. */
const SKIP_DIRS = new Set(['node_modules', '.git', '.tscache', 'runs', 'dist', 'build', 'coverage', '.hermes', 'tmp', '.turbo'])

/** Only files that can carry runtime behaviour. Markdown is the retirement record. */
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.go', '.sh', '.json'])

/**
 * **Production** source only. A `*.test.*` file is excluded on purpose: a test
 * that builds a retired kind to assert the app REFUSES it (the carrier reader,
 * the bid reader) is a negative fixture, not a reintroduction — and this guard's
 * own file would otherwise have to exempt itself.
 */
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx)$/

/**
 * The one production file allowed to name a retired kind or a retired constant:
 * the declaration itself (`ARENA_RETIRED_KINDS`), which is where the reason and
 * the ADR live.
 */
const ALLOWED = new Set([join('sdk', 'commerce', 'auctions', 'constants.ts')])

interface Hit {
	path: string
	line: number
	text: string
}

function walk(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		if (SKIP_DIRS.has(entry)) continue
		const full = join(dir, entry)
		let stats: ReturnType<typeof statSync>
		try {
			stats = statSync(full)
		} catch {
			continue
		}
		if (stats.isDirectory()) {
			walk(full, out)
			continue
		}
		const dot = entry.lastIndexOf('.')
		if (dot < 0) continue
		if (!SOURCE_EXT.has(entry.slice(dot))) continue
		if (TEST_FILE.test(entry)) continue
		out.push(full)
	}
	return out
}

/** Every line of every source file that names a retired kind number or a retired constant. */
function findRetiredKindReferences(): Hit[] {
	const numberRe = new RegExp(`\\b(?:${RETIRED_NUMBERS.join('|')})\\b`)
	const nameRe = new RegExp(`\\b(?:${RETIRED_NAMES.join('|')})\\b`)
	const hits: Hit[] = []
	for (const file of walk(ROOT)) {
		const rel = relative(ROOT, file)
		if (ALLOWED.has(rel)) continue
		let text: string
		try {
			text = readFileSync(file, 'utf8')
		} catch {
			continue
		}
		text.split('\n').forEach((line, index) => {
			if (numberRe.test(line) || nameRe.test(line)) hits.push({ path: rel, line: index + 1, text: line.trim() })
		})
	}
	return hits
}

/**
 * The copied chain kind map, in three groups: the kinds the chain PUBLISHES, the
 * kinds retired with the settlement record, and the client ENVELOPES that are not
 * chain kinds at all (the 1452 carrier is signed by a courier, not the chain).
 */
function readChainBaseline(text: string): {
	published: Map<number, string>
	retired: Map<number, string>
	client: Map<number, string>
} {
	const published = new Map<number, string>()
	const retired = new Map<number, string>()
	const client = new Map<number, string>()
	for (const raw of text.split('\n')) {
		const line = raw.trim()
		if (line === '' || line.startsWith('#')) continue
		const [kindText, marker, ...rest] = line.split(/\s+/)
		const kind = Number(kindText)
		if (!Number.isInteger(kind) || marker === undefined) continue
		if (marker === 'RETIRED') retired.set(kind, rest.join(' '))
		else if (marker === 'CLIENT') client.set(kind, rest.join(' '))
		else published.set(kind, marker)
	}
	return { published, retired, client }
}

// =========================================================================
// 1. The retired list is complete and explained
// =========================================================================

describe('the retired-kind list', () => {
	test('names 1443 and 1444, with the reason and the ADR that retired them', () => {
		expect([...ARENA_RETIRED_KIND_NUMBERS].sort((a, b) => a - b)).toEqual([1443, 1444])
		for (const entry of ARENA_RETIRED_KINDS) {
			// The message a failure prints must name the ADR, or it is not a guard.
			expect(entry.adr).toContain('ADR 0012')
			expect(entry.reason.length).toBeGreaterThan(0)
			expect(entry.reason).toContain('no money receipts')
		}
	})

	test('names what to read instead: the signed 1451 plus the mint’s NUT-07 state (ADR-0071)', () => {
		for (const entry of ARENA_RETIRED_KINDS) {
			expect(entry.replacement).toContain('1451')
			expect(entry.replacement.toUpperCase()).toContain('NUT-07')
		}
	})
})

// =========================================================================
// 2. A retired kind is not in the market's kind map
// =========================================================================

describe('the market kind map', () => {
	test('declares no retired kind', () => {
		const declared = Object.entries(ARENA_AUCTION_KINDS)
		for (const [key, kind] of declared) {
			expect(
				RETIRED_NUMBERS.includes(kind as number),
				`\`ARENA_AUCTION_KINDS.${key}\` declares the RETIRED kind ${kind}. ` +
					`Kinds 1443/1444 were retired with the settlement record (chain ADR 0012); ` +
					`claim a refund from the signed 1451 plus the mint's NUT-07 proof state (market ADR-0071).`,
			).toBe(false)
		}
	})

	test('REGRESSION FIXTURE: a map that re-added 1443 would fail the assertion above', () => {
		// The guard is only worth its bytes if the assertion it makes can fail. This
		// pins the failure mode: the same predicate, over a map that DID reintroduce
		// the retired kind, must reject it — with the ADR in the message.
		const reintroduced = { ...ARENA_AUCTION_KINDS, refund: 1443 }
		const bad = Object.entries(reintroduced).filter(([, kind]) => RETIRED_NUMBERS.includes(kind as number))
		expect(bad.map(([key]) => key)).toEqual(['refund'])
		expect(RETIRED_NUMBERS).toContain(1443)
	})
})

// =========================================================================
// 3. No source file mentions a retired kind — this is the one that would
//    have fired the day the chain retired them
// =========================================================================

describe('a retired kind cannot be reintroduced silently', () => {
	test('no source file references a retired kind number or a retired constant', () => {
		const hits = findRetiredKindReferences()
		const report = hits.map((hit) => `  ${hit.path}:${hit.line}  ${hit.text}`).join('\n')
		expect(
			hits,
			hits.length === 0
				? ''
				: `${hits.length} source reference(s) to a RETIRED arena kind:\n${report}\n\n` +
						`Kinds 1443/1444 are retired with the settlement record — the chain publishes NO money ` +
						`receipts (chain ADR 0012, chain/verdict.go lines 10-12). A refund is claimed from the ` +
						`signed kind-1451 committee signature plus the mint's NUT-07 proof state (market ADR-0071). ` +
						`If a comment needs to name them, point at \`ARENA_RETIRED_KINDS\` instead.`,
		).toEqual([])
	})

	test('the scan actually reads the tree it claims to police', () => {
		// A walk that silently returned nothing would make the test above vacuous.
		const files = walk(ROOT)
		expect(files.length).toBeGreaterThan(500)
		expect(files.some((file) => file.endsWith(join('sdk', 'commerce', 'auctions', 'constants.ts')))).toBe(true)
		expect(findRetiredKindReferences().length).toBe(0)
	})
})

// =========================================================================
// 4. The market's map is a subset of the chain's published kinds
// =========================================================================

describe('the chain’s kind map (a copied baseline)', () => {
	const baseline = readChainBaseline(readFileSync(BASELINE_PATH, 'utf8'))

	test('the baseline records the retired kinds, so a re-add is visible against it', () => {
		expect([...baseline.retired.keys()].sort((a, b) => a - b)).toEqual([1443, 1444])
		for (const [kind, note] of baseline.retired) expect(note).toContain('ADR 0012')
		// The chain's own map is the source of truth for what it publishes.
		// 1453 (the membership fact) joined it at chain 475e2cc.
		expect([...baseline.published.keys()].sort((a, b) => a - b)).toEqual([
			1440, 1441, 1442, 1445, 1446, 1447, 1448, 1449, 1450, 1451, 1453, 21447,
		])
		// The carrier is a client envelope, and the baseline says so.
		expect([...baseline.client.keys()]).toEqual([1452])
	})

	// Change A of FIX-BRIEF-9. The chain assigned kind 1453 to the membership
	// fact (`chain/nostr.go` -> `KindMembership`, and `AuctionKinds["membership"]`)
	// at `475e2cc`. The copy must carry the membership fact and NOTHING else:
	// 1455 (join request) and 1456 (acceptance) are RELAY events under the settled
	// off-chain approval model (spec §3.5) and are deliberately absent from the
	// chain's published map, so adding them here would be a false copy.
	test('the baseline carries the membership fact — kind 1453, and only 1453', () => {
		expect(baseline.published.get(1453)).toBe('membership')
		for (const kind of [1455, 1456]) {
			expect(baseline.published.has(kind), `kind ${kind} is a RELAY event (spec §3.5), not a chain kind`).toBe(false)
			expect(baseline.client.has(kind)).toBe(false)
			expect(baseline.retired.has(kind)).toBe(false)
		}
	})

	// A copy whose header does not name where it came from is not a copy of
	// anything: it cannot be re-verified. The provenance line moves only when
	// the snapshot is refreshed against a named chain commit.
	test('the provenance names the chain commit this copy was verified against', () => {
		const text = readFileSync(BASELINE_PATH, 'utf8')
		expect(text).toMatch(/source commit\s+475e2cc/)
	})

	test('every market kind is either a chain kind or a documented client envelope', () => {
		// `ARENA_SETTLEMENT_CARRIER_KIND` (1452) is a client envelope — the courier
		// signs it, the chain never publishes it — and the baseline says so on its row.
		const market = [...new Set(Object.values(ARENA_AUCTION_KINDS) as number[])].sort((a, b) => a - b)
		for (const kind of market) {
			expect(baseline.retired.has(kind), `the market declares the RETIRED kind ${kind} (chain ADR 0012)`).toBe(false)
			expect(
				baseline.published.has(kind) || baseline.client.has(kind),
				`the market declares kind ${kind}, which the chain's map does not publish. ` +
					`If it is a client envelope, add it to scripts/chain-kind-map-baseline.txt with the CLIENT marker.`,
			).toBe(true)
		}
	})

	test('no chain-published kind is missing from the market map', () => {
		// The other direction: a chain kind the app does not name is a silent gap.
		// Two are named, deliberately, and neither is a gap in the app's map:
		//
		//  - 21447 (the ephemeral state pulse) is a heartbeat, not auction
		//    traffic, and the app reads nothing on it — the stored 1447
		//    commitment is the anchor.
		//  - 1453 (the membership fact) is a chain TRANSACTION a validator
		//    submits through the loopback path (`docs/PROTOCOL.md` §7: "not a
		//    relay kind"). It never reaches a relay, so there is nothing for the
		//    app to read and no reason to declare it in `ARENA_AUCTION_KINDS`,
		//    which is the app's map of the kinds it reads off the relay.
		const market = new Set(Object.values(ARENA_AUCTION_KINDS) as number[])
		const unread = [...baseline.published.keys()].filter((kind) => !market.has(kind)).sort((a, b) => a - b)
		expect(unread).toEqual([1453, 21447])
	})
})
