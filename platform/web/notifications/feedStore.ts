/**
 * platform/web/notifications/feedStore.ts — the in-memory notification feed (ADR-0054 §1).
 *
 * Holds the items the monitor built from the events it read this session, newest first, de-duplicated by id
 * and capped (`mergeFeedItems`). Not persisted: the monitor clears it on every start and refills it from the
 * same initial read that seeds the ledger, so a reload or an account switch never shows another session's
 * items. Read state is not here either — it is judged against the ledger's read marks (`lastSeenFor`).
 */
import { Store } from '@tanstack/store'
import { mergeFeedItems, type NotificationFeedItem } from './feed'

export interface NotificationFeedState {
	readonly items: readonly NotificationFeedItem[]
}

export const notificationFeedStore = new Store<NotificationFeedState>({ items: [] })

export const notificationFeedActions = {
	/** Add or replace items (by id). `null`s — events a builder could not read — are skipped. */
	upsert(...incoming: readonly (NotificationFeedItem | null | undefined)[]): void {
		const items = incoming.filter((item): item is NotificationFeedItem => !!item)
		if (items.length === 0) return
		notificationFeedStore.setState((state) => ({ items: mergeFeedItems(state.items, items) }))
	},
	/** Empty the feed — on monitor start, account switch and sign-out. */
	clear(): void {
		notificationFeedStore.setState(() => ({ items: [] }))
	},
}
