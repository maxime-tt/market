/**
 * Which Workshop plugins a site has added (ADR-0060).
 *
 * The list lives in the site's app settings (the kind-31990 event), so it is
 * signed, survives redeploys and is the same on the server and in the browser.
 * Pure functions only: the server gates its routes with them, the browser its
 * menu and pages, and the Workshop's Add button writes through `setPluginAdded`.
 */

import type { AppSettings, PluginSetting } from './schemas/app'

type WithPlugins = Pick<AppSettings, 'plugins'> | null | undefined

/** True when the site has added `id` and not switched it off. */
export function isPluginAdded(settings: WithPlugins, id: string): boolean {
	return settings?.plugins?.some((plugin) => plugin.id === id && plugin.enabled) ?? false
}

/** Ids of every plugin the site has added and left on. */
export function addedPluginIds(settings: WithPlugins): Set<string> {
	return new Set((settings?.plugins ?? []).filter((plugin) => plugin.enabled).map((plugin) => plugin.id))
}

/**
 * The plugin list with `id` added or removed. Removing drops the entry, so the
 * list only ever holds what the site runs. Order is kept; re-adding moves
 * nothing and keeps the first `addedAt`.
 */
export function setPluginAdded(
	current: readonly PluginSetting[] | undefined,
	id: string,
	added: boolean,
	options: { now?: number; version?: string } = {},
): PluginSetting[] {
	const list = [...(current ?? [])]
	const index = list.findIndex((plugin) => plugin.id === id)
	if (!added) return list.filter((plugin) => plugin.id !== id)
	const entry: PluginSetting = {
		id,
		enabled: true,
		addedAt: index >= 0 ? (list[index].addedAt ?? options.now) : (options.now ?? Math.floor(Date.now() / 1000)),
		...(options.version ? { version: options.version } : index >= 0 && list[index].version ? { version: list[index].version } : {}),
	}
	if (index >= 0) list[index] = entry
	else list.push(entry)
	return list
}
