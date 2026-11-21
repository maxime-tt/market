/**
 * platform/web/app/collapsedNavSections.ts — which dashboard menu sections
 * the viewer folded away (ADR-0041).
 *
 * Kept in this browser's localStorage only: it is a display preference, not
 * account data, so it is never published to a relay.
 */

import { useCallback, useState } from 'react'

export const COLLAPSED_NAV_SECTIONS_KEY = 'dashboard_nav_collapsed'

/** Reads the stored set; anything unreadable counts as "nothing folded". */
export function readCollapsedNavSections(storage: Pick<Storage, 'getItem'> | undefined): Set<string> {
	try {
		const raw = storage?.getItem(COLLAPSED_NAV_SECTIONS_KEY)
		const parsed: unknown = raw ? JSON.parse(raw) : []
		return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [])
	} catch {
		return new Set()
	}
}

/** Returns the set with `title` folded or unfolded. */
export function toggleCollapsedNavSection(current: ReadonlySet<string>, title: string): Set<string> {
	const next = new Set(current)
	if (next.has(title)) next.delete(title)
	else next.add(title)
	return next
}

function browserStorage(): Storage | undefined {
	try {
		return typeof window === 'undefined' ? undefined : window.localStorage
	} catch {
		return undefined
	}
}

export function useCollapsedNavSections(): [ReadonlySet<string>, (title: string) => void] {
	const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsedNavSections(browserStorage()))
	const toggle = useCallback((title: string) => {
		setCollapsed((current) => {
			const next = toggleCollapsedNavSection(current, title)
			try {
				browserStorage()?.setItem(COLLAPSED_NAV_SECTIONS_KEY, JSON.stringify([...next]))
			} catch {
				// Private mode or a full quota: the fold still works for this visit.
			}
			return next
		})
	}, [])
	return [collapsed, toggle]
}
