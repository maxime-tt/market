/**
 * Bundle zod in `jitless` mode for the browser, so it never calls `new Function`.
 *
 * zod v4 compiles a fast parser for each `z.object()` when it can, and finds
 * out whether it can with a one-off `new Function("")` probe, run when the first
 * object schema is built. Under an enforced `script-src 'self'`
 * Content-Security-Policy the probe throws; zod catches it and falls back, but
 * the browser still fires a `securitypolicyviolation` (and sends a CSP report)
 * on every page load. With `jitless` set zod skips both the probe and the
 * compiled path; parse results are the same.
 *
 * The flag has to be set before any module builds a schema, and schemas are
 * built at module top level all over the bundle, so an app-level
 * `z.config({ jitless: true })` runs too late (code splitting evaluates the
 * shared chunks first). Instead this prepends the flag to zod's own
 * `v4/core/core.js`, the module that creates the shared config object
 * (`globalThis.__zod_globalConfig`, which every zod copy in the bundle shares),
 * so it is in place before zod itself finishes loading.
 *
 * Browser bundle only (`scripts/build-web.ts`, runtime bundling via
 * `bunfig.toml`); the server keeps zod's compiled parsers.
 */
import type { BunPlugin } from 'bun'

const ZOD_CORE = /[\\/]zod[\\/]v4[\\/]core[\\/]core\.js$/

export const JITLESS_PRELUDE = '(globalThis.__zod_globalConfig ??= {}).jitless = true;\n'

export const zodJitlessPlugin: BunPlugin = {
	name: 'zod-jitless',
	setup(build) {
		build.onLoad({ filter: ZOD_CORE }, async (args) => ({
			contents: JITLESS_PRELUDE + (await Bun.file(args.path).text()),
			loader: 'js',
		}))
	},
}

export default zodJitlessPlugin
