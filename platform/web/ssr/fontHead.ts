/**
 * platform/web/ssr/fontHead.ts — the bundled fonts in a server-rendered page's
 * `<head>` (ADR-0048).
 *
 * The shell adds `/fonts.css` from its first module (`platform/web/app/shellHead.ts`)
 * because Bun's CSS bundler would otherwise inline every face as base64 into
 * the main stylesheet. A page painted from server HTML must not depend on
 * that script: without it (or before the stylesheet it adds is applied) the
 * first paint falls back to Georgia and system sans and then reflows when the
 * client's fonts arrive. So the server writes the stylesheet link itself, and
 * preloads the faces every product and category page shows above the fold,
 * so they usually arrive before the main stylesheet does. The shell module
 * sees the link and does not add a second one.
 */

/** Served by `platform/server/http/static.ts` from `styles/fonts.css`. */
export const FONT_STYLESHEET_HREF = '/fonts.css'

/**
 * The faces of the Arena header, titles, prices and labels (the wordmark and
 * titles in Instrument Serif, body and nav in Plus Jakarta Sans, figures and
 * labels in JetBrains Mono), as `styles/fonts.css` names them.
 */
export const ABOVE_THE_FOLD_FONTS = [
	'/fonts/instrument-serif-latin-400-normal.woff2',
	'/fonts/plus-jakarta-sans-latin-wght-normal.woff2',
	'/fonts/jetbrains-mono-latin-500-normal.woff2',
	'/fonts/jetbrains-mono-latin-700-normal.woff2',
] as const

/** The `<head>` tags: one preload per face (CORS mode, as `@font-face` fetches them), then the stylesheet. */
export function fontHeadHtml(): string {
	const preloads = ABOVE_THE_FOLD_FONTS.map((href) => `\t\t<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin />\n`)
	return `${preloads.join('')}\t\t<link rel="stylesheet" href="${FONT_STYLESHEET_HREF}" data-fonts="" />\n`
}
