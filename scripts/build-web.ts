/**
 * Prebuilt, code-split web bundle (ADR-0027).
 *
 * Bun.serve's runtime HTML bundling ships the whole app as one chunk, because it
 * inlines dynamic imports. This builds the same `index.html` ahead of time with
 * `splitting: true`, so lazily loaded parts (the page editor, the pickup map, the
 * QR scanner, the intro animation) become their own chunks and public pages never
 * download them.
 *
 * Output: `dist/web/index.html` plus hashed files under `dist/web/_app/`. The
 * production server runs this on boot and serves the result
 * (`platform/server/http/prebuilt.ts`), falling back to runtime bundling if it
 * fails.
 *
 *   bun run build:web
 *
 * Debug switches: `OUT=dir` (output folder), `SMAP=1` (external sourcemaps),
 * `META=file.json` (metafile), `AR_ROUTE_SPLIT=0` (no route splitting),
 * `AR_BROTLI=0` (no `.br` copies).
 */
import tailwind from 'bun-plugin-tailwind'
import { tseepNoEvalPlugin } from './tseepNoEvalPlugin'
import { zodJitlessPlugin } from './zodJitlessPlugin'
import { basename } from 'node:path'
import { isServableAssetName } from '../platform/server/http/prebuilt'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { brotliCompressSync, constants as zlib } from 'node:zlib'

const OUT = process.env.OUT ?? 'dist/web'

// Route splitting (ADR-0037) leans on a TanStack internal. If an upgrade moves it,
// build unsplit rather than not at all.
const routeSplit =
	process.env.AR_ROUTE_SPLIT === '0'
		? null
		: await import('./routeSplitPlugin')
				.then((m) => m.routeSplitPlugin())
				.catch((error) => {
					console.warn('[route-split] off: could not load the TanStack splitter', error)
					return null
				})

await rm(OUT, { recursive: true, force: true })
const started = performance.now()
const result = await Bun.build({
	entrypoints: ['./platform/web/app/index.html'],
	outdir: OUT,
	target: 'browser',
	splitting: true,
	minify: true,
	sourcemap: process.env.SMAP ? 'external' : 'none',
	metafile: true,
	// tseepNoEvalPlugin and zodJitlessPlugin: no `eval` / `new Function` at run time, so
	// an enforced CSP needs no 'unsafe-eval' and reports nothing.
	plugins: routeSplit ? [routeSplit, tseepNoEvalPlugin, zodJitlessPlugin, tailwind] : [tseepNoEvalPlugin, zodJitlessPlugin, tailwind],
	// Runtime bundling leaves unset `process.env.X` reads as undefined; match it so
	// browser code that probes optional env vars doesn't hit a missing `process`.
	define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
	env: 'BUN_PUBLIC_*',
	publicPath: '/',
	naming: { entry: '[dir]/[name].[ext]', chunk: '_app/[name]-[hash].[ext]', asset: '_app/[name]-[hash].[ext]' },
})

if (process.env.META) await Bun.write(process.env.META, JSON.stringify((result as any).metafile ?? null))
if (!result.success) {
	for (const log of result.logs) console.error(log)
	process.exit(1)
}

// Every chunk must be a name `/_app/<file>` will serve, or the page 404s at runtime.
const unservable = result.outputs.map((o) => basename(o.path)).filter((n) => n !== 'index.html' && !isServableAssetName(n))
if (unservable.length) {
	console.error(`[build:web] the server would refuse: ${unservable.join(', ')}`)
	process.exit(1)
}

const js = result.outputs.filter((o) => o.path.endsWith('.js'))
const entry = result.outputs.find((o) => o.kind === 'entry-point' && o.path.endsWith('.js'))
const kb = (n: number) => `${Math.round(n / 1024)} KB`
console.log(
	`[build:web] ${result.outputs.length} files in ${Math.round(performance.now() - started)} ms · entry ${entry ? kb(entry.size) : '?'} · ${js.length} JS chunks · ${kb(js.reduce((n, o) => n + o.size, 0))} JS total`,
)

// Start the home page's own work with the bundle (ADR-0038): the home route's
// split chunk (and what it imports) and the two API reads boot makes. Without
// this the browser only learns of them once the entry chunk has run.
{
	const indexPath = `${OUT}/index.html`
	let html = await readFile(indexPath, 'utf8')
	const outputs = ((result as any).metafile?.outputs ?? {}) as Record<
		string,
		{ inputs?: Record<string, unknown>; imports?: { path: string; kind: string }[] }
	>
	const homeChunk = Object.keys(outputs).find((path) =>
		Object.keys(outputs[path].inputs ?? {}).some((input) => input.endsWith('routes/index.tsx?tsr-split=component')),
	)
	const preload = new Set<string>()
	const visit = (path: string) => {
		const name = path.replace(/^\.\//, '/')
		if (preload.has(name) || html.includes(`"${name}"`)) return
		preload.add(name)
		for (const imported of outputs[path]?.imports ?? []) if (imported.kind === 'import-statement') visit(imported.path)
	}
	if (homeChunk) visit(homeChunk)
	const links = [
		'<link rel="preload" href="/api/config" as="fetch" crossorigin>',
		'<link rel="preload" href="/api/routes" as="fetch" crossorigin>',
		...[...preload].map((href) => `<link rel="modulepreload" crossorigin href="${href}">`),
	]
	html = html.replace('</head>', `${links.join('')}</head>`)
	await writeFile(indexPath, html)
	console.log(`[build:web] preload: home route ${preload.size} chunk(s), /api/config, /api/routes`)
}

// Pre-compress with Brotli (ADR-0037) so the server can send `.br` files as-is.
// Files index.html loads up front are on every first visit, so they get the slow, smallest
// setting (11); lazy chunks get 9, which is close in size and ~20x faster.
if (process.env.AR_BROTLI !== '0') {
	const brStarted = performance.now()
	let raw = 0
	let packed = 0
	const html = await readFile(`${OUT}/index.html`, 'utf8')
	const firstLoad = new Set(Array.from(html.matchAll(/\/_app\/([^"'?#\s]+)/g), (m) => m[1]))
	for (const output of result.outputs) {
		if (!/\.(js|css|svg|json)$/.test(output.path)) continue
		const body = await readFile(output.path)
		const quality = firstLoad.has(output.path.split('/').pop()!) ? 11 : 9
		const br = brotliCompressSync(body, {
			params: { [zlib.BROTLI_PARAM_QUALITY]: quality, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length },
		})
		await writeFile(`${output.path}.br`, br)
		raw += body.length
		packed += br.length
	}
	console.log(`[build:web] brotli ${kb(raw)} → ${kb(packed)} in ${Math.round(performance.now() - brStarted)} ms`)
}
