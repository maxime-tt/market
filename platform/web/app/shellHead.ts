/**
 * platform/web/app/shellHead.ts — the two `<head>` links the shell adds at boot.
 *
 * This used to be an inline `<script>` in `index.html`. It is a module now so
 * the site can enforce `script-src 'self'` (no inline scripts, no hashes to
 * keep in step). It is the first module script in `index.html`, so Bun's HTML
 * bundler puts it at the head of the entry chunk and it runs before the app.
 *
 *  - The manifest link is added here rather than written in `index.html`
 *    because Bun's HTML bundler would otherwise try to resolve `/manifest.json`
 *    as an asset. It is served as-is from `public/` (`platform/server/http/static.ts`).
 *  - `/fonts.css` (`styles/fonts.css`) is linked here because Bun's CSS bundler
 *    would otherwise inline every face as base64 into the main stylesheet: 1 MB+
 *    that blocks the first paint. A server-rendered page (ADR-0048,
 *    `platform/web/ssr/fontHead.ts`) already links it in `<head>`, so it is only
 *    added when absent.
 */
import { FONT_STYLESHEET_HREF } from '../ssr/fontHead'

export const MANIFEST_HREF = '/manifest.json'

/** The slice of `Document` this needs, so a test can pass a stand-in. */
export interface ShellHeadDocument {
	head: { appendChild(node: unknown): unknown }
	createElement(tag: 'link'): { rel: string; href: string }
	querySelector(selector: string): unknown
}

export function addShellHeadLinks(doc: ShellHeadDocument): void {
	if (!doc.querySelector(`link[rel="manifest"]`)) {
		const manifest = doc.createElement('link')
		manifest.rel = 'manifest'
		manifest.href = MANIFEST_HREF
		doc.head.appendChild(manifest)
	}
	if (!doc.querySelector(`link[rel="stylesheet"][href="${FONT_STYLESHEET_HREF}"]`)) {
		const fonts = doc.createElement('link')
		fonts.rel = 'stylesheet'
		fonts.href = FONT_STYLESHEET_HREF
		doc.head.appendChild(fonts)
	}
}

if (typeof document !== 'undefined') addShellHeadLinks(document as unknown as ShellHeadDocument)
