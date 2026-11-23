/**
 * platform/web/layout/navBreakpoint.ts — the one navigation breakpoint.
 *
 * `AppBar` hides its list below `xl` and the layout has to know when the
 * navigation is compact; two thresholds deciding one question can disagree
 * (ADR-0049 §7). This module names the threshold once. The bar's `xl:` classes
 * (`ui/appbar/app-bar-view.tsx`) are the same value expressed as a class, and
 * the layout reads it here rather than inventing a second number.
 */

import { useMedia } from 'react-use'

/** Tailwind's `xl` (1280px): the width at which the navigation stops being compact. */
export const NAV_WIDE_QUERY = '(min-width: 1280px)'

/** Whether the viewport is wide enough for the inline navigation panel. */
export function useIsNavWide(): boolean {
	return useMedia(NAV_WIDE_QUERY, false)
}
