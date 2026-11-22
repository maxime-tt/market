import { createFileRoute } from '@tanstack/react-router'
import { InviteLandingRoute } from '@platform/web/invite/InviteHosts'

/** Invite links: `/join/@name`, `/join/<npub>`, optionally `/c/<cause>` (ADR-0042). */
export const Route = createFileRoute('/join/$')({
	component: () => <InviteLandingRoute prefix="join" />,
})
