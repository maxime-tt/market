import { createFileRoute } from '@tanstack/react-router'
import { InviteLandingRoute } from '@platform/web/invite/InviteHosts'

/** Invite links: `/600bn/@name`, `/600bn/<npub>`, optionally `/c/<cause>` (ADR-0042). */
export const Route = createFileRoute('/600bn/$')({
	component: () => <InviteLandingRoute prefix="600bn" />,
})
