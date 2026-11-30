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

/**
 * Old plugin ids still read as their new one, so a site that added a plugin
 * before it was renamed keeps it. Only the new id is written from now on.
 */
export const PLUGIN_ID_ALIASES: Readonly<Record<string, string>> = {
	'plebeian.clanker-audit': 'plebeian.security-audit',
}

/** The current id for `id` (itself, unless it's an old name). */
export function canonicalPluginId(id: string): string {
	return PLUGIN_ID_ALIASES[id] ?? id
}

/** True when the site has added `id` and not switched it off. */
export function isPluginAdded(settings: WithPlugins, id: string): boolean {
	const wanted = canonicalPluginId(id)
	return settings?.plugins?.some((plugin) => canonicalPluginId(plugin.id) === wanted && plugin.enabled) ?? false
}

/** Ids of every plugin the site has added and left on. */
export function addedPluginIds(settings: WithPlugins): Set<string> {
	return new Set((settings?.plugins ?? []).filter((plugin) => plugin.enabled).map((plugin) => canonicalPluginId(plugin.id)))
}

/**
 * The plugin list with `id` added or removed. Removing drops the entry, so the
 * list only ever holds what the site runs. Order is kept; re-adding moves
 * nothing and keeps the first `addedAt`. An entry under an old id (see
 * PLUGIN_ID_ALIASES) counts as the same plugin and is rewritten to the new id.
 */
export function setPluginAdded(
	current: readonly PluginSetting[] | undefined,
	id: string,
	added: boolean,
	options: { now?: number; version?: string } = {},
): PluginSetting[] {
	id = canonicalPluginId(id)
	const same = (plugin: PluginSetting) => canonicalPluginId(plugin.id) === id
	// Keep the first entry for this plugin (old or new id), drop any duplicates.
	const first = (current ?? []).findIndex(same)
	const list = (current ?? []).filter((plugin, i) => !same(plugin) || i === first)
	const index = list.findIndex(same)
	if (!added) return list.filter((plugin) => !same(plugin))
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
