import { createFileRoute } from '@tanstack/react-router'
import { InviteLandingRoute } from '@platform/web/invite/InviteHosts'

/** Invite links: `/21/@name`, `/21/<npub>`, optionally `/c/<cause>` (ADR-0042). */
export const Route = createFileRoute('/21/$')({
	component: () => <InviteLandingRoute prefix="21" />,
})
