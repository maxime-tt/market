/**
 * platform/web/notifications/feedCommands.ts — the two actions the notification panel executes itself
 * (ADR-0054 §3): `confirm-order` (seller) and `mark-received` (buyer).
 *
 * A notification is a snapshot of the moment its event arrived; the order may have moved since. So a command
 * never acts on the item: it re-reads the order from relays (`fetchOrder`), re-derives what the signed-in user
 * may do with the same rules `OrderActions` uses (`getOrderManagementActions`), and refuses — publishing
 * nothing — when the step no longer applies. Both commands publish one kind-16 status update and move no funds.
 *
 * Pure over its ports, so the refusal rules are unit-tested without a relay or a signer.
 */
import { getOrderManagementActions, getOrderRecipientPubkey } from '@sdk/commerce/orders'
import { resolveBuyerOrderStatus, type BuyerOrderStatus } from '@sdk/commerce/orders/orderStatus'
import type { FeedCommand } from './feed'

interface TaggedEvent {
	readonly tags: readonly (readonly string[])[]
}

/** The slice of `OrderWithRelatedEvents` a command reads (the real type satisfies it). */
export interface FeedCommandOrder {
	readonly order: TaggedEvent & { readonly id: string; readonly pubkey: string }
	readonly latestStatus?: TaggedEvent
	readonly shippingUpdates: readonly TaggedEvent[]
}

export interface FeedCommandPorts {
	/** The signed-in user's pubkey. */
	readonly me: string
	/** Re-read the order fresh from relays, by its `order` tag or creation event id. */
	fetchOrder(orderRef: string): Promise<FeedCommandOrder | null>
	/** Publish one status update on the order's creation event. */
	publishStatus(input: { orderEventId: string; status: 'confirmed' | 'completed' }): Promise<unknown>
}

/** A command that no longer applies. Its message is shown to the person as-is. */
export class FeedCommandRefused extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'FeedCommandRefused'
	}
}

const statusTag = (event: TaggedEvent): string | undefined => event.tags.find((tag) => tag[0] === 'status')?.[1]

/** Run one command against the order's current relay state. Resolves with the status published. */
export async function runFeedCommand(
	command: FeedCommand,
	orderRef: string,
	ports: FeedCommandPorts,
): Promise<{ published: 'confirmed' | 'completed'; previous: BuyerOrderStatus }> {
	const order = await ports.fetchOrder(orderRef)
	if (!order) throw new FeedCommandRefused('This order could not be read from your relays. Open it to try again.')

	const status = resolveBuyerOrderStatus(order.latestStatus?.tags?.map((tag) => [...tag]))
	const role =
		order.order.pubkey === ports.me
			? 'buyer'
			: getOrderRecipientPubkey({ tags: order.order.tags.map((tag) => [...tag]) }) === ports.me
				? 'seller'
				: 'other'
	const hasBeenShipped = order.shippingUpdates.some((update) => statusTag(update) === 'shipped')
	const allowed = getOrderManagementActions({ role, orderStatus: status, shippingStatus: hasBeenShipped ? 'shipped' : null })

	if (command === 'confirm-order') {
		if (role !== 'seller') throw new FeedCommandRefused('Only the seller can confirm this order.')
		if (!allowed.canConfirm) throw new FeedCommandRefused(`This order is already ${status}.`)
		await ports.publishStatus({ orderEventId: order.order.id, status: 'confirmed' })
		return { published: 'confirmed', previous: status }
	}

	if (role !== 'buyer') throw new FeedCommandRefused('Only the buyer can mark this order received.')
	if (!allowed.canReceive) {
		throw new FeedCommandRefused(
			hasBeenShipped
				? `This order is ${status}; it can be marked received while it is processing.`
				: 'This order has not been marked shipped yet.',
		)
	}
	await ports.publishStatus({ orderEventId: order.order.id, status: 'completed' })
	return { published: 'completed', previous: status }
}
