/**
 * appbar/nav-fit-estimate.ts — the nav-fit decision made without a browser.
 *
 * `use-nav-fit.ts` measures, after mount, whether the brand and the whole nav
 * list fit the bar's left lane. A server render (ADR-0048) has no layout to
 * measure, so it computes the same rule from the text: the advance widths of
 * the Arena wordmark and the nav link faces (`text-metrics.generated.ts`,
 * measured in Chromium) and the bar's fixed sizes below. The result is the
 * smallest content width of the bar at which the list fits. `AppBarView`
 * turns it into a container query, so the first paint already shows what the
 * measurement will decide, at any window width.
 *
 * Only valid where the wordmark is set in the Arena chrome (Instrument Serif
 * 24px, see `styles/arena-chrome.css`) and the links in the nav class
 * (Plus Jakarta Sans 500, 14px). Pure: no DOM, no React.
 */
import { NAV_FACE, WORDMARK_FACE, type FaceMetrics } from './text-metrics.generated'

/** The bar's fixed sizes, from `app-bar-view.tsx` and the host's wordmark and link classes. */
export const APP_BAR_SIZES = {
	wordmarkPx: 24,
	/** `tracking-[-0.01em]` on the wordmark. */
	wordmarkTrackingEm: -0.01,
	/** The logo (`h-8 w-8`) and the link's `gap-2`. */
	logoPx: 32,
	logoGapPx: 8,
	/** The left lane's `gap-5`, between the brand and the list. */
	laneGapPx: 20,
	navPx: 14,
	/** The list's `gap-x-6`. */
	navGapPx: 24,
	/** The bar's `gap-x-5` between its three equal tracks. */
	trackGapPx: 20,
} as const

/** The width a browser gives `text` in a face, in px (kerning applied, then letter-spacing per character). */
export function textWidth(text: string, face: FaceMetrics, sizePx: number, letterSpacingPx = 0): number {
	const chars = Array.from(text)
	const fallback = face.advances.n ?? 500
	let units = 0
	for (let i = 0; i < chars.length; i++) {
		units += face.advances[chars[i]] ?? fallback
		if (i > 0) units += face.kerning[chars[i - 1] + chars[i]] ?? 0
	}
	return (units * sizePx) / 1000 + chars.length * letterSpacingPx
}

export interface NavFitInput {
	/** The instance name the wordmark shows. */
	brand: string
	/** Whether the wordmark has the instance logo in front of it. */
	hasLogo: boolean
	/** The nav list's labels, in order. */
	labels: readonly string[]
}

/**
 * The smallest content width (px) of the bar at which the brand and the whole
 * list fit the left lane, by the rule `use-nav-fit.ts` measures:
 * `ceil(brand) + gap + ceil(list) <= lane`, where the lane is a third of the
 * bar's content width less the two track gaps. The lane's `clientWidth` is
 * rounded, hence the half pixel.
 */
export function estimateNavFitMinWidth({ brand, hasLogo, labels }: NavFitInput): number {
	const s = APP_BAR_SIZES
	if (labels.length === 0) return 0
	const name = textWidth(brand, WORDMARK_FACE, s.wordmarkPx, s.wordmarkTrackingEm * s.wordmarkPx)
	const brandWidth = Math.ceil((hasLogo ? s.logoPx + s.logoGapPx : 0) + name)
	const listWidth = Math.ceil(
		labels.reduce((sum, label) => sum + textWidth(label, NAV_FACE, s.navPx), 0) + s.navGapPx * (labels.length - 1),
	)
	const need = brandWidth + s.laneGapPx + listWidth
	return Math.ceil(3 * (need - 0.5) + 2 * s.trackGapPx)
}
