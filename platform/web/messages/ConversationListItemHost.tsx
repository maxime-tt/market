import { useBreakpoint } from '@platform/web/app/useBreakpoint'
import { appNotificationsBinding, unseenMessagesFor } from '@platform/web/notifications'
import { UserCardHost } from '@platform/web/profiles/userCardHosts'
import { ConversationListItemView } from '@ui/messages/messaging-views'
import { useRouterState } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'

export interface ConversationItemData {
	pubkey: string
	profile: { displayName?: string; name?: string; avatar?: string } | undefined
	lastMessageAt: number | undefined
	lastMessageSnippet: string
	lastMessageKind: number | undefined
	isUnread?: boolean
}

/**
 * The conversation-row href for a given route prefix. `detailBase` is where the
 * detail route is mounted: `/messages` in browse, `/dashboard/home/messages` in the
 * seller console (ADR-0049 §5).
 */
export const conversationHrefFor = (pubkey: string, detailBase = '/messages') => `${detailBase}/${pubkey}`

/** Browse detail href. Kept for existing callers; equivalent to `conversationHrefFor(pubkey)`. */
export const conversationHref = (pubkey: string) => conversationHrefFor(pubkey)

interface ConversationListItemHostProps {
	conversation: ConversationItemData
	/**
	 * Route prefix the row links into. Browse uses `/messages` (the default);
	 * the seller console passes `/dashboard/home/messages` (ADR-0049 §5).
	 */
	detailBase?: string
}

/**
 * Platform host for the messages conversation row. It wires the derived unseen
 * counts and route state and delegates rendering to
 * `@ui/messages/messaging-views`; the identity rendering is delegated to the
 * reusable `UserCardHost`. Replaces the retiring
 * `src/components/messages/ConversationListItem.tsx`.
 */
export function ConversationListItemHost({ conversation, detailBase = '/messages' }: ConversationListItemHostProps) {
	const { pubkey, lastMessageAt, lastMessageSnippet } = conversation
	const breakpoint = useBreakpoint()
	const ledgerCounts = useStore(appNotificationsBinding.store, (snapshot) => snapshot.ledger.counts)
	const href = conversationHrefFor(pubkey, detailBase)
	const isActive = useRouterState({ select: (state) => state.location.pathname === href })

	return (
		<ConversationListItemView
			href={href}
			userCard={<UserCardHost pubkey={pubkey} size="sm" onPress="none" />}
			lastMessageAt={lastMessageAt}
			lastMessageSnippet={lastMessageSnippet}
			unseenCount={unseenMessagesFor(ledgerCounts, pubkey)}
			isMobile={breakpoint === 'sm'}
			isActive={isActive}
		/>
	)
}
