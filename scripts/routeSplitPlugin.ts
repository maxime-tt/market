/**
 * Route code splitting for `Bun.build` (ADR-0037).
 *
 * TanStack Router's own plugin (`@tanstack/router-plugin`, `autoCodeSplitting`)
 * targets Vite, Rspack, Webpack and esbuild; its hooks never fire under Bun's
 * bundler. This wraps the same compiler, so every file route's `component`,
 * `errorComponent` and `notFoundComponent` move into their own chunk and are
 * fetched when the route is first visited. Route config (`loader`,
 * `validateSearch`, `beforeLoad`) stays in the main bundle, so matching and
 * preloading work as before.
 *
 * - `platform/web/routes/**.tsx` is compiled into a "reference" route that
 *   imports `./file.tsx?tsr-split=component`.
 * - Those `?tsr-split=` / `?tsr-shared=` ids load the same file, compiled down
 *   to just that part.
 *
 * Fails soft: if the compiler throws for a file, that file is bundled as is
 * (unsplit) and the build carries on. `AR_ROUTE_SPLIT=0` turns it off.
 */
import type { BunPlugin } from 'bun'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
// The compiler is not in the package's public exports; pin by path. A
// `@tanstack/router-plugin` upgrade that moves it fails the import loudly at
// build time (see the fallback in build-web.ts).
import {
	compileCodeSplitReferenceRoute,
	compileCodeSplitSharedRoute,
	compileCodeSplitVirtualRoute,
	computeSharedBindings,
} from '../node_modules/@tanstack/router-plugin/dist/esm/core/code-splitter/compilers.js'
import { defaultCodeSplitGroupings, splitRouteIdentNodes } from '../node_modules/@tanstack/router-plugin/dist/esm/core/constants.js'
// `decodeIdentifier` moved from router-plugin's `code-splitter/path-ids.js` to
// router-utils' public entry in @tanstack/router-plugin 1.168.7.
import { decodeIdentifier } from '@tanstack/router-utils'

const ROUTE_FILE = /[\\/]platform[\\/]web[\\/]routes[\\/].+\.tsx$/
const NOT_A_ROUTE = /(\.test\.tsx|[\\/]__root\.tsx)$/
const SPLIT_ID = /\?tsr-(split|shared)=/

export function routeSplitPlugin(): BunPlugin {
	const sharedBindings = new Map<string, Set<string>>()
	const stats = { split: 0, skipped: 0, failed: [] as string[] }

	return {
		name: 'tanstack-route-split',
		setup(build) {
			build.onResolve({ filter: SPLIT_ID }, (args) => ({ path: resolve(dirname(args.importer), args.path), namespace: 'file' }))

			build.onLoad({ filter: SPLIT_ID }, (args) => {
				const [base, query = ''] = args.path.split('?')
				const code = readFileSync(base, 'utf8')
				const params = new URLSearchParams(query)
				if (params.has('tsr-shared')) {
					const shared = sharedBindings.get(base)
					const out = shared?.size ? compileCodeSplitSharedRoute({ code, sharedBindings: shared, filename: args.path }).code : code
					return { contents: out, loader: 'tsx' }
				}
				const grouping = [...new Set(decodeIdentifier(params.get('tsr-split') ?? ''))].filter(
					(p): p is (typeof splitRouteIdentNodes)[number] => (splitRouteIdentNodes as readonly string[]).includes(p),
				)
				const out = compileCodeSplitVirtualRoute({
					code,
					filename: args.path,
					splitTargets: grouping,
					sharedBindings: sharedBindings.get(base),
				})
				return { contents: out.code, loader: 'tsx' }
			})

			build.onLoad({ filter: ROUTE_FILE }, (args) => {
				const code = readFileSync(args.path, 'utf8')
				if (NOT_A_ROUTE.test(args.path) || !code.includes('createFileRoute(')) return { contents: code, loader: 'tsx' }
				try {
					const shared = computeSharedBindings({ code, filename: args.path, codeSplitGroupings: defaultCodeSplitGroupings })
					if (shared.size > 0) sharedBindings.set(args.path, shared)
					const compiled = compileCodeSplitReferenceRoute({
						code,
						codeSplitGroupings: defaultCodeSplitGroupings,
						targetFramework: 'react',
						filename: args.path,
						id: args.path,
						addHmr: false,
						sharedBindings: shared.size > 0 ? shared : undefined,
						isProduction: true,
						// No HMR compiler plugins in a production build (the old
						// `getReferenceRouteCompilerPlugins({ addHmr: false })` returned none).
						compilerPlugins: undefined,
					})
					if (!compiled) {
						stats.skipped++
						return { contents: code, loader: 'tsx' }
					}
					stats.split++
					return { contents: compiled.code, loader: 'tsx' }
				} catch (error) {
					stats.failed.push(`${args.path}: ${(error as Error).message}`)
					return { contents: code, loader: 'tsx' }
				}
			})

			build.onEnd?.(() => {
				const failed = stats.failed.length ? ` · ${stats.failed.length} unsplit: ${stats.failed.join('; ')}` : ''
				console.log(`[route-split] ${stats.split} routes split · ${stats.skipped} unchanged${failed}`)
			})
		},
	}
}
