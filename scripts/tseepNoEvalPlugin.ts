/**
 * Bundle tseep's eval-free emitter for the browser.
 *
 * NDK (and `@nostr-dev-kit/sync`, `@nostr-dev-kit/wallet`) import
 * `EventEmitter` from `tseep`. Its default build (`lib/ee.js`) stores listeners
 * in a "baked" task collection that builds its call functions with `eval`
 * (`lib/task-collection/bake-collection.js`), which an enforced
 * `script-src 'self'` Content-Security-Policy refuses. tseep ships a drop-in
 * build with the same `EventEmitter` class and prototype methods that keeps
 * listeners in plain arrays (`lib/ee-safe.js`); `lib/fallback.js` picks it
 * at runtime, but only after its own `eval` probe, which a CSP still reports.
 *
 * So bare `tseep` imports resolve straight to `lib/ee-safe.js`. The only
 * difference is the internal shape of `emitter.events` (arrays rather than a
 * TaskCollection); nothing in the NDK packages or this repo reads it. tseep's
 * own benchmark puts the safe build a little behind the baked one, which does
 * not show at the app's event rates.
 *
 * Used by `scripts/build-web.ts` and by runtime bundling (`bunfig.toml`).
 * Resolved from the importer's directory, so a nested tseep copy is respected.
 */
import type { BunPlugin } from 'bun'
import { dirname } from 'node:path'

export const tseepNoEvalPlugin: BunPlugin = {
	name: 'tseep-no-eval',
	setup(build) {
		build.onResolve({ filter: /^tseep$/ }, (args) => ({
			path: Bun.resolveSync('tseep/lib/ee-safe.js', args.importer ? dirname(args.importer) : process.cwd()),
		}))
	},
}

export default tseepNoEvalPlugin
