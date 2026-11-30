/**
 * Same-origin, resized image URLs (ADR-0067).
 *
 * A listing image is published as the seller's own URL (nostr.build,
 * nostrcheck.me, primal.net …), often a multi-megabyte original shown in a card
 * a few hundred pixels wide. `thumbnailSrc` points such a URL at this
 * instance's `/api/img` route, which fetches it once, resizes it to the asked
 * width and serves WebP from its own cache. The browser never contacts the
 * third-party host.
 *
 * Only absolute `https:` raster URLs are rewritten. Relative and same-origin
 * URLs, `data:`/`blob:`, SVG and video are returned unchanged, as is anything
 * when thumbnails are switched off (`setThumbnailsEnabled(false)`).
 */

const SKIP_EXTENSIONS = /\.(svgz?|mp4|webm|mov|m4v|ogv)(\?|#|$)/i

let enabled = true

/** Switch thumbnail rewriting on or off (an instance without the route, tests). */
export function setThumbnailsEnabled(on: boolean): void {
	enabled = on
}

export function thumbnailSrc(src: string, width: number): string {
	if (!enabled || !src.startsWith('https://')) return src
	if (SKIP_EXTENSIONS.test(src)) return src
	if (typeof window !== 'undefined' && window.location && src.startsWith(`${window.location.origin}/`)) return src
	return `/api/img?w=${Math.round(width)}&u=${encodeURIComponent(src)}`
}
