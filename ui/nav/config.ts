/**
 * Per-experience navigation configuration (ADR-0049 §3).
 *
 * The navigation component is shared; only its configuration changes. This
 * module is data plus one pure lookup — no React, no router, no store, no I/O.
 */

import type { Experience } from './experience'
import { navSectionsFor, type NavSection } from './model'

export interface NavExperienceConfig {
	experience: Experience
	/** Whether this experience's top bar shows the product search. Browse only. */
	search: boolean
	/**
	 * Whether the top bar shows the main nav list (Products / Auctions /
	 * Community and the operator's pins). Every experience (ADR-0059), so
	 * opening a dashboard never hides the way back to the market.
	 */
	mainNav: boolean
	/** The sections this experience's panel shows (unresolved model data). */
	sections: readonly NavSection[]
}

/** The configuration for one experience. Product search belongs to browse only. */
export function navConfigFor(experience: Experience): NavExperienceConfig {
	return {
		experience,
		search: experience === 'browse',
		mainNav: true,
		sections: navSectionsFor(experience),
	}
}
